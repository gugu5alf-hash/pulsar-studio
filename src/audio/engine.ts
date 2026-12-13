// Motor de audio en tiempo real: transporte, planificador con look-ahead, metrónomo,
// automatización, previsualización y grabación de notas.
import { PPQ, STEP_TICKS, type Project } from '../state/types';
import { getState, setState, useStore, currentPattern, mutate } from '../state/store';
import { AudioGraph, type GraphLike } from './graph';
import { NativeGraph, clock, setEngineMode, useAudioDevice } from '../native/engineNative';
import { liveResolver } from '../native/native';
import { automationTargetsInSong, patternLength, songLength } from './sequence';
import { fireChunk, timeOf, type ChunkCtx } from './playback';
import { timeline, tickToBBS, snapToMeter, beatLenAt, bpmAt } from './tempo';
import { uid } from '../util/misc';

interface Anchor { time: number; tick: number; spt: number }

const CHUNK = STEP_TICKS; // planificar de semicorchea en semicorchea

/** Interpola el tick entre la ancla `a` y la siguiente (exacto con cambios de tempo). */
function interp(anchors: Anchor[], a: Anchor, t: number) {
  const i = anchors.indexOf(a);
  const b = anchors[i + 1];
  if (b && b.tick > a.tick && b.time > a.time) return a.tick + ((t - a.time) / (b.time - a.time)) * (b.tick - a.tick);
  return Math.max(a.tick, a.tick + (t - a.time) / a.spt);
}

function makeTimer(cb: () => void, ms: number) {
  // Temporizador en un Worker: no se ralentiza cuando la pestaña está en segundo plano.
  try {
    const src = `let id=null;onmessage=e=>{if(e.data==='start'){clearInterval(id);id=setInterval(()=>postMessage(0),${ms});}else{clearInterval(id);}}`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = cb;
    return { start: () => w.postMessage('start'), stop: () => w.postMessage('stop') };
  } catch {
    let id: any = null;
    return { start: () => { clearInterval(id); id = setInterval(cb, ms); }, stop: () => clearInterval(id) };
  }
}

export class Engine {
  ctx: AudioContext | null = null;
  graph: GraphLike | null = null;
  webGraph: AudioGraph | null = null;
  /** 'native': el audio lo hace el motor JUCE de pulsar-host (escritorio); 'web': Web Audio. */
  backend: 'web' | 'native' = 'web';
  nativeGraph: NativeGraph | null = null;
  /** Reloj de audio del backend activo (segundos). */
  now(): number { return this.backend === 'native' ? clock.currentTime : (this.ctx?.currentTime ?? 0); }
  analyser: AnalyserNode | null = null;
  playing = false;
  startTick = 0; // posición cuando está detenido / pausado
  schedTick = 0; schedTime = 0;
  rangeStart = 0; rangeEnd = 0;
  anchors: Anchor[] = [];
  firstChunk = false;
  timer = makeTimer(() => this.schedule(), 25);
  metroGain: GainNode | null = null;
  recordHeld = new Map<number, { start: number; patId: string; vel: number }>();

  ensure(): AudioContext {
    if (!this.ctx) {
      const sr = getState().prefs.sampleRate;
      const ctx = new AudioContext(sr ? { latencyHint: 'interactive', sampleRate: sr } : { latencyHint: 'interactive' });
      this.ctx = ctx;
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
      this.analyser.connect(ctx.destination);
      this.webGraph = new AudioGraph(ctx, true, this.analyser);
      this.webGraph.native = liveResolver; // plugins nativos con puente (escritorio sin motor nativo)
      this.metroGain = ctx.createGain(); this.metroGain.connect(ctx.destination);
      if (this.backend === 'web') { this.graph = this.webGraph; this.webGraph.sync(getState().project); }
      if (!this.subscribed) {
        this.subscribed = true;
        let pending = false;
        useStore.subscribe((s, prev) => {
          if (s.project === prev.project || pending) return;
          pending = true;
          queueMicrotask(() => { pending = false; const q = getState().project; this.graph?.sync(q); this.checkScheduled(q); });
        });
      }
      this.ctxListeners.forEach((f) => f(ctx));
    }
    if (this.ctx.state !== 'running') void this.ctx.resume();
    return this.ctx;
  }

  /** Cambia de motor (Web Audio <-> nativo). Detiene la reproducción. */
  setBackend(b: 'web' | 'native') {
    if (b === this.backend) return;
    this.stop();
    this.graph?.stopAll();
    this.backend = b;
    setEngineMode(b === 'native');
    if (b === 'native') { this.nativeGraph ??= new NativeGraph('live'); this.graph = this.nativeGraph; }
    else this.graph = this.webGraph;
    this.ensure();
    this.graph?.sync(getState().project);
  }

  subscribed = false;
  ctxListeners = new Set<(c: AudioContext) => void>();

  /** Reinicia el motor de audio (p. ej. para aplicar otra frecuencia de muestreo). */
  async restart() {
    this.stop();
    const old = this.ctx;
    this.ctx = null; this.webGraph = null; this.analyser = null;
    if (this.backend === 'web') this.graph = null;
    if (old) await old.close().catch(() => {});
    const c = this.ensure();
    (window as any).__pulsarCtx = c;
    return c;
  }

  get project(): Project { return getState().project; }
  spt(p = this.project) { return 60 / (p.bpm * PPQ); }

  /** Lo activa la grabadora de audio: la canción no se detiene al llegar al final. */
  openEnded = false;
  computeRange() {
    const p = this.project;
    const st = getState();
    if (st.mode === 'pattern') {
      this.rangeStart = 0;
      this.rangeEnd = patternLength(p, currentPattern(p));
    } else if (p.loop.enabled && p.loop.end > p.loop.start) {
      this.rangeStart = p.loop.start; this.rangeEnd = p.loop.end;
    } else {
      this.rangeStart = 0; this.rangeEnd = songLength(p);
      // grabando (notas o audio) el transporte sigue más allá del final de la canción
      if (this.openEnded || st.recording) this.rangeEnd = Math.max(this.rangeEnd, this.startTick + PPQ * 4 * 4096);
    }
  }

  play(fromTick?: number) {
    const ctx = this.ensure();
    if (this.playing) this.graph!.stopAll();
    this.scheduled = [];
    this.computeRange();
    let t = fromTick ?? this.startTick;
    if (t < this.rangeStart || t >= this.rangeEnd) t = this.rangeStart;
    this.schedTick = t;
    void ctx;
    this.schedTime = this.now() + (this.backend === 'native' ? 0.03 : 0.06);
    this.anchors = [{ time: this.schedTime, tick: t, spt: 60 / (PPQ * timeline(this.project, getState().mode).bpm(t)) }];
    this.playing = true;
    this.firstChunk = true;
    if (getState().mode === 'song') this.graph!.automated = automationTargetsInSong(this.project);
    this.schedule();
    this.timer.start();
    setState({ playState: 'playing' });
  }

  pause() {
    if (!this.playing) return;
    this.startTick = this.getPosition();
    this.halt();
    setState({ playState: 'paused' });
  }

  stop() {
    const wasPlaying = this.playing;
    this.halt();
    this.finishRecording();
    // Stop devuelve al inicio (del bucle / canción)
    this.computeRange();
    this.startTick = getState().mode === 'song' && this.project.loop.enabled ? this.project.loop.start : (wasPlaying || getState().playState === 'paused' ? this.rangeStart : 0);
    setState({ playState: 'stopped' });
  }

  /** Notas ya programadas o sonando (planificador): se cortan si su nota se borra, se mueve o se acorta. */
  scheduled: { chId: string; patId?: string; noteId?: string; clipId?: string; clipStart?: number; clipOffset?: number; tick: number; key: number; local?: number; len: number | null; when: number; dur: number | null; voice: { end: number; stop(t: number): void } }[] = [];

  /** Compara las notas programadas con el proyecto editado y corta las que ya no existen tal cual. */
  checkScheduled(p: Project) {
    if (!this.scheduled.length) return;
    const now = this.now();
    // con el motor nativo el corte se aplica en el próximo bloque: un instante en el pasado equivale a "ya"
    const cut = (t: number) => Math.max(t, now);
    this.scheduled = this.scheduled.filter((s) => s.voice.end > now);
    for (const s of this.scheduled) {
      const ch = p.channels.find((c) => c.id === s.chId);
      const pat = s.patId ? p.patterns.find((x) => x.id === s.patId) : undefined;
      if (!ch || !pat) { s.voice.stop(cut(s.when)); continue; }
      if (s.clipId) {
        // modo canción: el clip que la contiene se borró, se movió, se recortó o se silenció
        const c = p.clips.find((x) => x.id === s.clipId);
        if (!c || c.muted || p.tracks[c.track]?.mute || c.patternId !== s.patId || c.start !== s.clipStart || c.offset !== s.clipOffset || s.tick >= c.start + c.length) { s.voice.stop(cut(s.when)); continue; }
      }
      if (s.noteId?.startsWith('step:')) {
        const i = +s.noteId.slice(5);
        const st = pat.steps[s.chId]?.[i];
        const gone = !st || !st.on || i >= pat.length || ch.sampler.root !== s.key;
        // un golpe del step sequencer que ya suena (sampler) sigue hasta su final natural; uno que aún no empezó, no suena
        if (gone && (s.len != null || s.when > now)) s.voice.stop(cut(s.when));
        continue;
      }
      const n = pat.notes[s.chId]?.find((x) => x.id === s.noteId);
      if (!n || n.key !== s.key || n.start !== s.local) { s.voice.stop(cut(s.when)); continue; }
      if (s.len != null && s.dur != null && n.len < s.len) {
        // acortada: termina en el nuevo final (mismo tempo dentro de la nota)
        const end = s.when + s.dur * (n.len / s.len);
        s.voice.stop(cut(end));
        s.len = n.len; s.dur = end - s.when;
      }
    }
    this.scheduled = this.scheduled.filter((s) => s.voice.end > now);
  }

  private halt() {
    this.timer.stop();
    this.playing = false;
    this.scheduled = [];
    if (this.graph) {
      this.graph.stopAll();
      this.graph.automated.clear();
      this.graph.tempoOverride = null;
      this.graph.chanCutoff.clear();
      this.graph.sync(this.project);
      // los canales con carril de pitch bend en algún patrón vuelven a su bend propio
      const t = this.backend === 'native' ? 0 : this.now();
      for (const ch of this.project.channels) if (this.project.patterns.some((pt) => pt.bend?.[ch.id]?.length)) this.graph.pitchBend(ch.id, ch.bend ?? 0, t);
    }
  }

  togglePlay() {
    if (this.playing) this.pause(); else this.play();
  }

  /** Salta a una posición (en ticks). Si está sonando, continúa desde ahí. */
  setPosition(tick: number) {
    tick = Math.max(0, Math.round(tick));
    if (this.playing) { this.graph!.stopAll(); this.play(tick); }
    else { this.startTick = tick; setState({ playState: getState().playState === 'paused' ? 'paused' : 'stopped' }); this.notifyPos(); }
  }

  posListeners = new Set<() => void>();
  notifyPos() { this.posListeners.forEach((f) => f()); }

  /** Tick que suena en el instante `t` del reloj de audio (según las anclas planificadas). */
  tickAtTime(t: number): number {
    if (!this.playing) return this.startTick;
    let a = this.anchors[0];
    for (const x of this.anchors) { if (x.time <= t) a = x; else break; }
    if (!a) return this.startTick;
    return interp(this.anchors, a, t);
  }

  /** Posición actual en ticks (interpolada según el reloj de audio). */
  getPosition(): number {
    if (!this.playing || !this.ctx) return this.startTick;
    const now = this.now();
    let a = this.anchors[0];
    for (const x of this.anchors) { if (x.time <= now) a = x; else break; }
    // descartar anclas viejas
    while (this.anchors.length > 2 && this.anchors[1].time <= now) this.anchors.shift();
    if (!a) return this.startTick;
    return interp(this.anchors, a, now);
  }

  private track: NonNullable<ChunkCtx['onNote']> = (ev, voice, when, dur) => {
    if (!voice || !ev.noteId) return;
    const clip = ev.clipId ? getState().project.clips.find((x) => x.id === ev.clipId) : undefined;
    this.scheduled.push({ chId: ev.channelId, patId: ev.patId, noteId: ev.noteId, clipId: ev.clipId, clipStart: clip?.start, clipOffset: clip?.offset, tick: ev.tick, key: ev.key, local: ev.local, len: ev.len, when, dur, voice });
  };

  private schedule() {
    if (!this.playing || !this.graph) return;
    const st = getState();
    const p = st.project;
    const horizon = this.now() + st.prefs.lookaheadMs / 1000;
    // el rango puede cambiar (patrón más largo, clips nuevos...)
    this.computeRange();
    if (this.schedTick >= this.rangeEnd || this.schedTick < this.rangeStart) { this.schedTick = this.rangeStart; }
    const tl = timeline(p, st.mode);
    if (this.scheduled.length > 512) { const now = this.now(); this.scheduled = this.scheduled.filter((x) => x.voice.end > now); }
    let guard = 0;
    while (this.schedTime < horizon && guard++ < 64) {
      const from = this.schedTick;
      const to = Math.min(from + CHUNK - (from % CHUNK), this.rangeEnd);
      if (st.mode === 'song') { const bpm = tl.bpm(from); this.graph.tempoOverride = bpm; this.graph.setTempo(bpm); }
      const c: ChunkCtx = { graph: this.graph, p, mode: st.mode, tl, from, to, time: this.schedTime, includeOngoing: this.firstChunk, smoothAutomation: true, onNote: this.track };
      fireChunk(c);
      this.firstChunk = false;
      if (st.metronome) this.metronome(p, c, st.prefs.metronomeVol);
      const dur = tl.sec(to) - tl.sec(from);
      this.schedTime += dur;
      this.schedTick = to;
      if (this.schedTick >= this.rangeEnd) {
        this.schedTick = this.rangeStart;
        this.firstChunk = st.mode === 'song';
      }
      this.anchors.push({ time: this.schedTime, tick: this.schedTick, spt: 60 / (PPQ * tl.bpm(this.schedTick)) });
    }
  }

  private metronome(p: Project, c: ChunkCtx, vol: number) {
    // tiempos según el mapa de compases (respeta cambios de compás)
    let beatStart = snapToMeter(p, c.from, 'beat', false);
    if (beatStart < c.from) beatStart += beatLenAt(p, beatStart);
    for (let x = beatStart; x < c.to; x = x + beatLenAt(p, x)) {
      const bbs = tickToBBS(p, x);
      const when = timeOf(c, x);
      if (this.backend === 'native') { this.nativeGraph?.click(when, bbs.beat === 0, vol); continue; }
      const ctx = this.ctx!;
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = bbs.beat === 0 ? 1760 : 1175;
      g.gain.setValueAtTime(vol * 0.6, when); g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
      o.connect(g).connect(this.metroGain!); o.start(when); o.stop(when + 0.06);
    }
  }

  // ---------------- Previsualización ----------------
  previewNote(channelId: string, key: number, vel = 0.8): () => void {
    this.ensure();
    const ch = this.project.channels.find((c) => c.id === channelId);
    if (!ch || !this.graph) return () => {};
    // con el motor nativo, t = 0 significa "ya" (el motor la pone al principio del próximo bloque)
    const t = this.backend === 'native' ? 0 : this.now() + 0.005;
    const v = this.graph.noteOn(ch, key, vel, t, ch.kind === 'sampler' ? null : 30); // se sostiene hasta soltar (máx. 30 s)
    return () => v?.stop(this.backend === 'native' ? Math.max(this.now(), 1e-6) : this.now());
  }

  previewSample(sampleId: string, rate = 1, maxSec = 8) {
    this.ensure();
    this.previewVoice?.stop(this.now());
    this.previewVoice = this.graph!.playSample(sampleId, this.backend === 'native' ? 0 : this.now() + 0.005, 0, maxSec, 0, 0.9, rate);
  }
  previewVoice: { stop(t: number): void } | null = null;
  stopPreview() { this.previewVoice?.stop(this.now()); }

  // ---------------- Grabación (teclado de PC / piano) ----------------
  /** Latencia de salida en segundos: lo que se OYE va por detrás de getPosition() (lo que se está calculando). */
  outputLatencySec(): number {
    if (this.backend === 'native') {
      const c = useAudioDevice.getState().current;
      return c ? ((c.bufferSize ?? 0) + (c.outputLatency ?? 0)) / (c.sampleRate || 48000) : 0;
    }
    const c = this.ctx as (AudioContext & { outputLatency?: number }) | null;
    return c ? (c.baseLatency || 0) + (c.outputLatency || 0) : 0;
  }
  /** Posición dentro del patrón de lo que se oye ahora: se descuenta la latencia de salida (quien toca sigue lo que
   *  oye) y, en modo canción, se cuenta desde el clip del patrón que suena (no desde el principio de la canción). */
  private recordPos(patId: string): number {
    const p = this.project;
    const pat = p.patterns.find((x) => x.id === patId)!;
    const L = patternLength(p, pat);
    const now = this.getPosition();
    const tick = Math.max(0, now - (this.outputLatencySec() * bpmAt(p, now) * PPQ) / 60);
    if (getState().mode === 'song') {
      const c = p.clips.find((c) => c.kind === 'pattern' && c.patternId === patId && !c.muted && tick >= c.start && tick < c.start + c.length);
      if (c) return (tick - c.start + c.offset) % L;
    }
    return tick % L;
  }
  recordNoteOn(key: number, vel: number) {
    const st = getState();
    if (!st.recording || !this.playing) return;
    const pat = currentPattern(this.project);
    this.recordHeld.set(key, { start: this.recordPos(pat.id), patId: pat.id, vel });
  }
  recordNoteOff(key: number) {
    const h = this.recordHeld.get(key);
    if (!h) return;
    this.recordHeld.delete(key);
    const st = getState();
    const chId = st.pianoChannel ?? st.selectedChannel;
    if (!chId) return;
    const p = this.project;
    const pat = p.patterns.find((x) => x.id === h.patId);
    if (!pat) return;
    const L = patternLength(p, pat);
    let end = this.recordPos(pat.id);
    if (end < h.start) end += L;
    const q = STEP_TICKS / 2; // cuantización suave a 1/2 step
    const start = Math.round(h.start / q) * q;
    const len = Math.max(q, Math.round((end - h.start) / q) * q);
    mutate('Grabar nota', (d) => {
      const pt = d.patterns.find((x) => x.id === h.patId)!;
      (pt.notes[chId] ??= []).push({ id: uid('n'), key, start: start % L, len, vel: h.vel });
    });
  }
  finishRecording() { for (const k of [...this.recordHeld.keys()]) this.recordNoteOff(k); }
}

export const engine = new Engine();
