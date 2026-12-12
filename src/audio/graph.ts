// Grafo de audio: canales (instrumentos) -> pistas del mixer (efectos, paneo, fader) -> master.
// Independiente del tipo de contexto: se usa en tiempo real y para exportar (OfflineAudioContext).
import type { Channel, FxSlot, MixerTrack, Project } from '../state/types';
import { createFx, type FxInstance } from './effects';
import { getSample } from './samples';
import { loadedInstrument, ensureLoaded, zonesFor } from '../instruments/library';
import { Bridge } from '../native/bridge';
import type { NativeResolver } from '../native/native';

const smooth12 = (p: AudioParam, v: number, t: number) => { p.cancelScheduledValues(t); if (t <= 0) { p.value = v; p.setValueAtTime(v, 0); } else p.setTargetAtTime(v, t, 0.012); };
const smooth = (p: AudioParam, v: number, t: number) => { p.cancelScheduledValues(t); if (t <= 0) { p.value = v; p.setValueAtTime(v, 0); } else p.setTargetAtTime(v, t, 0.015); };

export class MixerStrip {
  input: GainNode; panner: StereoPannerNode; fader: GainNode; muteGain: GainNode;
  // PDC (compensación de latencia de plugins nativos):
  //  · `input` recibe canales/monitorización (latencia 0) y pasa por `inDelay` hasta alinearse con lo que
  //    llega de otras pistas a `busIn` (ya compensado por arista en `edges`).
  //  · `pdc` es la salida post-fader de la pista; de ahí sale una DelayNode por cada destino.
  inDelay: DelayNode; busIn: GainNode; sum: GainNode;
  pdc: GainNode;
  edges = new Map<number, DelayNode>();
  outLatency = 0; // muestras de retraso de la salida de esta pista respecto a la entrada directa
  fx: (FxInstance | null)[] = [];
  fxKeys: string[] = [];
  routesKey = '';
  analyserL?: AnalyserNode; analyserR?: AnalyserNode;
  peak = [0, 0]; clip = false;
  constructor(public ctx: BaseAudioContext, public id: number, metering: boolean) {
    this.input = ctx.createGain();
    this.inDelay = ctx.createDelay(4);
    this.busIn = ctx.createGain();
    this.sum = ctx.createGain();
    this.panner = ctx.createStereoPanner();
    this.fader = ctx.createGain();
    this.muteGain = ctx.createGain();
    this.pdc = ctx.createGain();
    this.input.connect(this.inDelay).connect(this.sum);
    this.busIn.connect(this.sum);
    this.panner.connect(this.fader).connect(this.muteGain).connect(this.pdc);
    this.sum.connect(this.panner);
    if (metering) {
      const sp = ctx.createChannelSplitter(2);
      this.analyserL = ctx.createAnalyser(); this.analyserR = ctx.createAnalyser();
      this.analyserL.fftSize = 512; this.analyserR.fftSize = 512;
      this.muteGain.connect(sp); sp.connect(this.analyserL, 0); sp.connect(this.analyserR, 1);
    }
  }
  rebuildChain(slots: (FxSlot | null)[], bpm: number, mk?: (slot: FxSlot) => FxInstance | null) {
    const keys = slots.map((s) => (s && s.enabled ? `${s.id}:${s.type}:${s.pluginRef ?? ''}` : ''));
    if (keys.join('|') === this.fxKeys.join('|')) return false;
    // reutilizar instancias existentes por id
    const old = new Map<string, FxInstance>();
    this.fx.forEach((f, i) => { if (f && this.fxKeys[i]) old.set(this.fxKeys[i], f); });
    this.sum.disconnect();
    this.fx.forEach((f) => f && f.output.disconnect());
    const next: (FxInstance | null)[] = slots.map((s, i) => {
      if (!s || !s.enabled) return null;
      const k = keys[i];
      const ex = old.get(k);
      if (ex) { old.delete(k); return ex; }
      if (s.type === 'plugin') return mk ? mk(s) : null;
      return createFx(this.ctx, s, bpm);
    });
    old.forEach((f) => f.dispose());
    let node: AudioNode = this.sum;
    for (const f of next) if (f) { node.connect(f.input); node = f.output; }
    node.connect(this.panner);
    this.fx = next; this.fxKeys = keys;
    return true;
  }
  readMeter(): [number, number] {
    if (!this.analyserL || !this.analyserR) return [0, 0];
    const buf = new Float32Array(this.analyserL.fftSize);
    const pk = (a: AnalyserNode) => { a.getFloatTimeDomainData(buf); let m = 0; for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > m) m = v; } return m; };
    const l = pk(this.analyserL), r = pk(this.analyserR);
    if (l > 1 || r > 1) this.clip = true;
    return [l, r];
  }
}

export class ChannelStrip {
  input: GainNode; panner: StereoPannerNode; out: GainNode;
  /** Pitch bend del canal en cents: se conecta al `detune` de cada voz (también las que ya suenan). */
  bend: ConstantSourceNode;
  bendNorm = 0; bendRange = 2; lastProjBend = 0;
  target = -1;
  constructor(public ctx: BaseAudioContext) {
    this.input = ctx.createGain(); this.panner = ctx.createStereoPanner(); this.out = ctx.createGain();
    this.input.connect(this.panner).connect(this.out);
    this.bend = ctx.createConstantSource(); this.bend.offset.value = 0; this.bend.start(0);
  }
}

/** Valor de 14 bits de pitch bend MIDI (0..16383, centro 8192) a -1..1 y viceversa. */
export const bendFrom14 = (v: number) => Math.max(-1, Math.min(1, (v - 8192) / (v >= 8192 ? 8191 : 8192)));
export const bendTo14 = (n: number) => Math.round(8192 + Math.max(-1, Math.min(1, n)) * (n >= 0 ? 8191 : 8192));

interface Voice { stop(t: number): void; end: number; channelId: string; key: number }
export type VoiceLike = Voice;
/** Lo que el planificador (playback.ts / engine.ts) necesita de un grafo: Web Audio o el motor nativo. */
export interface GraphLike {
  automated: Set<string>;
  tempoOverride: number | null;
  chanCutoff: Map<string, number>;
  sync(p: Project): void;
  setTempo(bpm: number): void;
  noteOn(ch: Channel, key: number, vel: number, time: number, dur: number | null): Voice | null;
  playSample(sampleId: string, time: number, offsetSec: number, durSec: number | null, track: number, gain?: number, rate?: number): Voice | null;
  applyTarget(target: string, value: number, time: number, rampTo?: boolean): void;
  pitchBend(chId: string, norm: number, time: number, ramp?: boolean): void;
  stopAll(t?: number): void;
  strip(id: number): { readMeter(): [number, number]; clip: boolean; fx: any[] } | undefined;
  bridgeInfo(ref: string): { B: number; D: number; direct: boolean } | null;
}

export class AudioGraph implements GraphLike {
  masterOut: GainNode;
  strips = new Map<number, MixerStrip>();
  chans = new Map<string, ChannelStrip>();
  voices: Voice[] = [];
  lastNoteFreq = new Map<string, number>();
  reversed = new Map<string, AudioBuffer>();
  bpm = 120;
  automated = new Set<string>(); // targets bajo control de automatización
  constructor(public ctx: BaseAudioContext, public metering: boolean, destination?: AudioNode) {
    this.masterOut = ctx.createGain();
    this.masterOut.connect(destination ?? ctx.destination);
  }

  strip(id: number) { return this.strips.get(id); }

  /** Sincroniza el grafo con el estado del proyecto (barato: sólo cambia lo necesario). */
  sync(p: Project) {
    const t = this.ctx.currentTime;
    for (const c of p.channels) if (c.kind === 'multi' && c.instrumentId && !loadedInstrument(c.instrumentId)) void ensureLoaded(c.instrumentId, this.ctx).catch(() => {});
    this.setTempo(this.tempoOverride ?? p.bpm);
    if (!this.automated.has('master.vol')) smooth(this.masterOut.gain, p.masterVol, t);
    const anySolo = p.mixer.some((m) => m.solo && m.id !== 0);
    // pistas del mixer
    const seen = new Set<number>();
    for (const mt of p.mixer) {
      seen.add(mt.id);
      let s = this.strips.get(mt.id);
      if (!s) { s = new MixerStrip(this.ctx, mt.id, this.metering); this.strips.set(mt.id, s); }
      this.applyTrack(s, mt, anySolo, t);
    }
    for (const [id, s] of this.strips) if (!seen.has(id)) { s.pdc.disconnect(); s.edges.forEach((e) => e.disconnect()); s.muteGain.disconnect(); s.input.disconnect(); s.fx.forEach((f) => f?.dispose()); this.strips.delete(id); }
    // enrutamiento (después de crear todas)
    for (const mt of p.mixer) {
      const s = this.strips.get(mt.id)!;
      const key = mt.id === 0 ? 'master' : mt.routes.join(',');
      if (key !== s.routesKey) {
        try { s.pdc.disconnect(); } catch { /* */ }
        s.edges.forEach((e) => { try { e.disconnect(); } catch { /* */ } });
        s.edges.clear();
        if (mt.id === 0) s.pdc.connect(this.masterOut);
        else for (const r of mt.routes) {
          const d = this.strips.get(r); if (!d) continue;
          const e = this.ctx.createDelay(4);
          s.pdc.connect(e).connect(d.busIn);
          s.edges.set(r, e);
        }
        s.routesKey = key;
      }
    }
    // canales
    const seenCh = new Set<string>();
    for (const ch of p.channels) {
      seenCh.add(ch.id);
      let c = this.chans.get(ch.id);
      if (!c) { c = new ChannelStrip(this.ctx); this.chans.set(ch.id, c); }
      if (!this.automated.has(`ch:${ch.id}:vol`)) smooth(c.input.gain, ch.mute ? 0 : ch.vol, t);
      if (!this.automated.has(`ch:${ch.id}:pan`)) smooth(c.panner.pan, ch.pan, t);
      const rng = ch.bendRange ?? 2;
      if (rng !== c.bendRange) { c.bendRange = rng; if (c.bendNorm) this.pitchBend(ch.id, c.bendNorm, t); }
      const pb = ch.bend ?? 0;
      if (!this.automated.has(`ch:${ch.id}:bend`) && pb !== c.lastProjBend) { c.lastProjBend = pb; this.pitchBend(ch.id, pb, t); }
      const tgt = p.mixer.some((m) => m.id === ch.mixerTrack) ? ch.mixerTrack : 0;
      if (c.target !== tgt) {
        c.out.disconnect();
        c.out.connect(this.strips.get(tgt)!.input);
        c.target = tgt;
      }
    }
    for (const [id, c] of this.chans) if (!seenCh.has(id)) { c.out.disconnect(); try { c.bend.stop(); c.bend.disconnect(); } catch { /* */ } this.chans.delete(id); }
    // instrumentos nativos
    for (const ch of p.channels) {
      const want = ch.kind === 'plugin' && ch.pluginRef ? ch.pluginRef : null;
      const cur = this.chBridges.get(ch.id);
      if (cur && cur.ref === want) continue;
      if (cur) { cur.b.dispose(); this.chBridges.delete(ch.id); }
      if (want && this.native) {
        const b = this.newBridge('instrument', want);
        b.output.connect(this.chans.get(ch.id)!.input);
        this.chBridges.set(ch.id, { ref: want, b });
        this.trackReady(b);
        const cs = this.chans.get(ch.id)!;
        if (cs.bendNorm) { const v = bendTo14(cs.bendNorm); b.midi(this.ctx.currentTime, 0xe0, v & 127, v >> 7); }
      }
    }
    for (const [id, x] of this.chBridges) if (!seenCh.has(id)) { x.b.dispose(); this.chBridges.delete(id); }
    this.updatePdc(p);
  }

  // ------------------- Plugins nativos -------------------
  native: NativeResolver | null = null;
  chBridges = new Map<string, { ref: string; b: Bridge }>();
  private pending: Promise<void>[] = [];
  private lastProject: Project | null = null;
  totalLatency = 0; // muestras que los efectos nativos retrasan la mezcla
  private trackReady(b: Bridge) {
    const pr = b.ready.then(() => { if (this.lastProject) this.updatePdc(this.lastProject); }).catch(() => {});
    this.pending.push(pr);
  }
  /** Espera a que todos los puentes estén conectados (antes de exportar). */
  async nativeReady() { await Promise.all(this.pending); }
  bridges(): Bridge[] {
    const out = [...this.chBridges.values()].map((x) => x.b);
    this.strips.forEach((s) => s.fx.forEach((f) => { if (f && (f as NativeFx).bridge) out.push((f as NativeFx).bridge); }));
    return out;
  }
  /** Datos del puente en vivo de un plugin (para mostrar la latencia real). */
  bridgeInfo(ref: string) { const b = this.bridgesFor(ref)[0]; return b ? { B: b.B, D: b.D, direct: b.direct } : null; }
  private bridgesFor(ref: string): Bridge[] {
    const out: Bridge[] = [];
    this.chBridges.forEach((x) => { if (x.ref === ref) out.push(x.b); });
    this.strips.forEach((s) => s.fx.forEach((f) => { if (f && (f as NativeFx).ref === ref) out.push((f as NativeFx).bridge); }));
    return out;
  }
  private newBridge(kind: 'instrument' | 'effect', ref: string) {
    const n = this.native!;
    const D = n.blocksFor ? n.blocksFor(this.ctx) : n.D;
    const b = new Bridge(this.ctx, kind, n.B, D, n.instFor(ref, this.ctx), { direct: n.direct });
    b.onLatency = () => { if (this.lastProject) this.updatePdc(this.lastProject); };
    return b;
  }
  makeNativeFx = (slot: FxSlot): FxInstance | null => {
    if (!this.native || !slot.pluginRef) return null;
    const fx = new NativeFx(this.ctx, slot.pluginRef, this.newBridge('effect', slot.pluginRef));
    fx.setMix(slot.mix, this.ctx.currentTime);
    this.trackReady(fx.bridge);
    return fx;
  };
  /** Compensación de latencia: cada pista se retrasa lo que le falta para igualar a la más lenta. */
  /**
   * Compensación de latencia sobre el grafo de enrutado real (incluye buses):
   * llegada(v) = máx(0, salida(u) de cada pista u que envía a v); salida(v) = llegada(v) + latencia propia(v).
   * Entrada directa (canales) se retrasa llegada(v); cada arista u→v se retrasa llegada(v) − salida(u).
   */
  updatePdc(p: Project) {
    this.lastProject = p;
    const own = (s: MixerStrip) => s.fx.reduce((a, f) => a + ((f as NativeFx | null)?.bridge ? (f as NativeFx).bridge.latency : 0), 0);
    const preds = new Map<number, number[]>();
    for (const mt of p.mixer) if (mt.id !== 0) for (const r of mt.routes) { if (!preds.has(r)) preds.set(r, []); preds.get(r)!.push(mt.id); }
    const arrive = new Map<number, number>(), out = new Map<number, number>();
    const visiting = new Set<number>();
    const outOf = (id: number): number => {
      if (out.has(id)) return out.get(id)!;
      if (visiting.has(id)) return 0; // ciclo (no debería haberlos)
      visiting.add(id);
      let a = 0;
      for (const u of preds.get(id) ?? []) a = Math.max(a, outOf(u));
      visiting.delete(id);
      const s = this.strips.get(id);
      arrive.set(id, a); out.set(id, a + (s ? own(s) : 0));
      return out.get(id)!;
    };
    const sr = this.ctx.sampleRate;
    const set = (prm: AudioParam, smp: number) => { const d = smp / sr; if (Math.abs(prm.value - d) > 1e-7) prm.setValueAtTime(d, this.ctx.currentTime); };
    this.strips.forEach((s, id) => {
      const o = outOf(id);
      s.outLatency = o;
      set(s.inDelay.delayTime, arrive.get(id) ?? 0);
      s.edges.forEach((e, r) => { outOf(r); set(e.delayTime, Math.max(0, (arrive.get(r) ?? 0) - o)); });
    });
    this.totalLatency = this.strips.has(0) ? outOf(0) : 0;
  }

  /** Salida post-fader de una pista alineada con la mezcla final (para stems). */
  stemTap(id: number): AudioNode | undefined {
    const s = this.strips.get(id); if (!s) return undefined;
    const d = this.ctx.createDelay(4);
    d.delayTime.value = Math.max(0, this.totalLatency - s.outLatency) / this.ctx.sampleRate;
    s.pdc.connect(d);
    return d;
  }

  private applyTrack(s: MixerStrip, mt: MixerTrack, anySolo: boolean, t: number) {
    const muted = mt.mute || (anySolo && mt.id !== 0 && !mt.solo);
    smooth(s.input.gain, mt.gain, t);
    if (!this.automated.has(`mx:${mt.id}:vol`)) smooth(s.fader.gain, mt.vol, t);
    if (!this.automated.has(`mx:${mt.id}:pan`)) smooth(s.panner.pan, mt.pan, t);
    smooth(s.muteGain.gain, muted ? 0 : 1, t);
    s.rebuildChain(mt.fx, this.bpm, this.makeNativeFx);
    mt.fx.forEach((slot, i) => {
      const inst = s.fx[i];
      if (!slot || !inst) return;
      if (!this.automated.has(`fx:${mt.id}:${i}:mix`)) inst.setMix(slot.mix, t);
      for (const [k, v] of Object.entries(slot.params)) {
        if (this.automated.has(`fx:${mt.id}:${i}:${k}`)) continue;
        if ((inst as any).params?.[k] !== v) inst.setParam(k, v, t);
      }
    });
  }

  /** Aplica un valor de automatización en el instante `time` (valor real, no normalizado). */
  applyTarget(target: string, value: number, time: number, rampTo = false) {
    const set = (p: AudioParam) => { if (rampTo) p.linearRampToValueAtTime(value, time); else { p.cancelScheduledValues(time); p.setValueAtTime(value, time); } };
    const parts = target.split(':');
    if (target === 'master.vol') return set(this.masterOut.gain);
    if (parts[0] === 'ch') {
      const c = this.chans.get(parts[1]); if (!c) return;
      if (parts[2] === 'vol') set(c.input.gain);
      else if (parts[2] === 'pan') set(c.panner.pan);
      else if (parts[2] === 'cutoff') this.chanCutoff.set(parts[1], value);
      else if (parts[2] === 'bend') { this.pitchBend(parts[1], value, time, rampTo); c.lastProjBend = NaN; }
      return;
    }
    if (parts[0] === 'mx') {
      const s = this.strips.get(+parts[1]); if (!s) return;
      if (parts[2] === 'vol') set(s.fader.gain); else if (parts[2] === 'pan') set(s.panner.pan);
      return;
    }
    if (parts[0] === 'pl') {
      for (const b of this.bridgesFor(parts[1])) b.param(time, +parts[2], value);
      return;
    }
    if (parts[0] === 'fx') {
      const s = this.strips.get(+parts[1]); const f = s?.fx[+parts[2]]; if (!f) return;
      if (parts[3] === 'mix') f.setMix(value, time); else f.setParam(parts[3], value, time);
    }
  }
  chanCutoff = new Map<string, number>();
  /**
   * Pitch bend de un canal (-1..1). Instrumentos propios: mueve el detune de todas sus voces (rango del canal).
   * Plugins nativos: envía el mensaje MIDI de pitch bend (el plugin aplica su propio rango).
   */
  pitchBend(chId: string, norm: number, time: number, ramp = false) {
    const c = this.chans.get(chId); if (!c) return;
    norm = Math.max(-1, Math.min(1, norm));
    c.bendNorm = norm;
    const cents = norm * c.bendRange * 100;
    const t = Math.max(time, this.ctx.currentTime);
    if (ramp) c.bend.offset.linearRampToValueAtTime(cents, t);
    else { c.bend.offset.cancelScheduledValues(t); c.bend.offset.setValueAtTime(cents, t); }
    const x = this.chBridges.get(chId);
    if (x) { const v = bendTo14(norm); x.b.midi(t, 0xe0, v & 127, v >> 7); }
  }
  tempoOverride: number | null = null; // tempo actual del mapa de tempo durante la reproducción
  setTempo(bpm: number) {
    if (Math.abs(this.bpm - bpm) < 0.01) return;
    this.bpm = bpm;
    this.strips.forEach((s) => s.fx.forEach((f) => f?.setTempo(bpm)));
  } // corte de filtro automatizado del sintetizador

  // ------------------- Voces -------------------
  private reversedBuffer(id: string, buf: AudioBuffer) {
    let r = this.reversed.get(id);
    if (!r) {
      r = this.ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
      for (let c = 0; c < buf.numberOfChannels; c++) { const s = buf.getChannelData(c), d = r.getChannelData(c); for (let i = 0; i < s.length; i++) d[i] = s[s.length - 1 - i]; }
      this.reversed.set(id, r);
    }
    return r;
  }

  /** Dispara una nota en un canal. dur = null => one-shot (sample completo). Devuelve la voz. */
  noteOn(ch: Channel, key: number, vel: number, time: number, dur: number | null): Voice | null {
    const strip = this.chans.get(ch.id);
    if (!strip) return null;
    this.voices = this.voices.filter((v) => v.end > this.ctx.currentTime - 0.1);
    if (ch.kind === 'plugin') return this.pluginVoice(ch, key, vel, time, dur);
    if (ch.kind === 'multi') return this.multiVoice(ch, strip, key, vel, time, dur);
    return ch.kind === 'sampler' ? this.samplerVoice(ch, strip, key, vel, time, dur) : this.synthVoice(ch, strip, key, vel, time, dur);
  }

  private pluginVoice(ch: Channel, key: number, vel: number, time: number, dur: number | null): Voice | null {
    const x = this.chBridges.get(ch.id);
    if (!x) return null;
    const b = x.b;
    b.midi(time, 0x90, key, Math.max(1, Math.round(vel * 127)));
    const end = time + Math.max(0.01, dur ?? 0.25);
    b.midi(end, 0x80, key, 0);
    const voice: Voice = { channelId: ch.id, key, end, stop: (t: number) => { if (t >= voice.end) return; b.midi(t, 0x80, key, 0); voice.end = t; } };
    this.voices.push(voice);
    return voice;
  }

  /** Contador de notas por canal para la alternancia (round robin), igual que en el motor nativo. */
  private seq = new Map<string, number>();
  private multi: { channelId: string; offBy: number; end: number; kill(t: number): void }[] = [];
  /** Voz de instrumento multisample (bibliotecas SFZ/SF2 convertidas): una fuente por zona que coincide con la nota. */
  private multiVoice(ch: Channel, strip: ChannelStrip, key: number, vel: number, time: number, dur: number | null): Voice | null {
    const ref = ch.instrumentId; if (!ref) return null;
    const li = loadedInstrument(ref);
    if (!li) { void ensureLoaded(ref, this.ctx).catch(() => {}); return null; }
    const n = this.seq.get(ch.id) ?? 0; this.seq.set(ch.id, n + 1);
    const zs = zonesFor(li.def, key, vel, n);
    if (!zs.length) return null;
    const ctx = this.ctx;
    const v2g = li.def.vel2gain ?? 1;
    this.multi = this.multi.filter((m) => m.end > ctx.currentTime - 0.1);
    const parts: { release(t: number): void; kill(t: number): void; end: number; oneShot: boolean }[] = [];
    for (const z of zs) {
      if (z.group) for (const m of this.multi) if (m.channelId === ch.id && m.offBy === z.group) m.kill(time);
      const buf = li.buffers.get(z.sample); if (!buf) continue;
      const fsr = li.fileSr.get(z.sample) ?? buf.sampleRate;
      const src = ctx.createBufferSource(); src.buffer = buf;
      src.playbackRate.value = Math.pow(2, ((key - z.root) * (z.keyTrack ?? 100)) / 1200 + (z.tune ?? 0) / 1200);
      strip.bend.connect(src.detune);
      if (z.loopEnd !== undefined && z.loopStart !== undefined && z.loopStart >= 0 && z.loopEnd > z.loopStart) { src.loop = true; src.loopStart = z.loopStart / fsr; src.loopEnd = z.loopEnd / fsr; }
      const env = ctx.createGain();
      const a = Math.max(0.001, z.a ?? 0.002), h = z.h ?? 0, d = Math.max(0.001, z.d ?? 0), s = z.s ?? 1, r = Math.max(0.005, z.r ?? 0.25);
      env.gain.value = 0;
      env.gain.setValueAtTime(0, time); env.gain.linearRampToValueAtTime(1, time + a);
      if (h > 0) env.gain.setValueAtTime(1, time + a + h);
      env.gain.setTargetAtTime(s, time + a + h, d / 3);
      const amp = ctx.createGain(); amp.gain.value = (z.gain ?? 1) * (1 - v2g + v2g * vel * vel);
      let head: AudioNode = src;
      let fdet: AudioParam | null = null;
      if (z.cutoff) {
        const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = z.reso ?? 0;
        f.frequency.value = z.cutoff * Math.pow(2, ((z.cutVel ?? 0) * (vel - 1) + (z.cutKey ?? 0) * key) / 1200);
        const depth = (z.fegDepth ?? 0) + (z.fegVel ?? 0) * vel;
        if (depth) {
          // envolvente del filtro en cents sobre el parámetro detune (mismas primitivas que el motor nativo)
          const fd = Math.max(0, z.fegDelay ?? 0), fa = Math.max(0.001, z.fegA ?? 0), fh = z.fegH ?? 0, fdd = Math.max(0.001, z.fegD ?? 0), fs = z.fegS ?? 1;
          fdet = f.detune; fdet.value = 0;
          fdet.setValueAtTime(0, time + fd); fdet.linearRampToValueAtTime(depth, time + fd + fa);
          if (fh > 0) fdet.setValueAtTime(depth, time + fd + fa + fh);
          fdet.setTargetAtTime(depth * fs, time + fd + fa + fh, fdd / 3);
        }
        head.connect(f); head = f;
      }
      head.connect(env).connect(amp);
      let out: AudioNode = amp;
      if (z.pan) {
        // paneo de potencia constante por zona con la misma ley que el motor nativo (centro = 1, 1)
        amp.channelCountMode = 'explicit'; amp.channelCount = 2; amp.channelInterpretation = 'speakers';
        const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2), gl = ctx.createGain(), gr = ctx.createGain();
        const x = (Math.max(-1, Math.min(1, z.pan)) + 1) / 2;
        gl.gain.value = Math.cos((x * Math.PI) / 2) * Math.SQRT2; gr.gain.value = Math.sin((x * Math.PI) / 2) * Math.SQRT2;
        amp.connect(sp); sp.connect(gl, 0); sp.connect(gr, 1); gl.connect(mg, 0, 0); gr.connect(mg, 0, 1); out = mg;
      }
      out.connect(strip.input);
      src.start(time, (z.offset ?? 0) / fsr);
      // instante en que se suelta la nota (Infinity: aún sostenida). Una nota programada ya trae su final; si después
      // se borra, se acorta o se suelta antes (previsualización), se vuelve a soltar en el instante anterior.
      let releasedAt = Infinity;
      const part = {
        oneShot: !!z.oneShot,
        end: z.oneShot || !src.loop ? time + (buf.duration - (z.offset ?? 0) / fsr) / src.playbackRate.value : Infinity,
        release: (t: number) => {
          if (z.oneShot || t >= releasedAt) return; releasedAt = t;
          try { env.gain.cancelAndHoldAtTime(t); env.gain.setTargetAtTime(0, t, r / 4); if (fdet) { fdet.cancelAndHoldAtTime(t); fdet.setTargetAtTime(0, t, Math.max(0.005, z.fegR ?? 0.25) / 4); } src.stop(t + r * 1.6); } catch { /* ya parada */ }
          part.end = Math.min(part.end, t + r * 1.6);
        },
        kill: (t: number) => { releasedAt = Math.min(releasedAt, t); try { env.gain.cancelAndHoldAtTime(t); env.gain.setTargetAtTime(0, t, 0.01); src.stop(t + 0.08); } catch { /* */ } part.end = Math.min(part.end, t + 0.08); },
      };
      src.onended = () => { try { strip.bend.disconnect(src.detune); out.disconnect(); } catch { /* */ } };
      if (dur != null) part.release(time + Math.max(dur, 0.005));
      parts.push(part);
      if (z.offBy) this.multi.push({ channelId: ch.id, offBy: z.offBy, get end() { return part.end; }, kill: part.kill });
    }
    if (!parts.length) return null;
    const voice: Voice = {
      channelId: ch.id, key, end: Math.max(...parts.map((p) => p.end)),
      stop: (t: number) => { if (t >= voice.end) return; for (const p of parts) { if (p.oneShot) p.kill(t); else p.release(t); } voice.end = Math.max(...parts.map((p) => p.end)); },
    };
    this.voices.push(voice);
    return voice;
  }

  private samplerVoice(ch: Channel, strip: ChannelStrip, key: number, vel: number, time: number, dur: number | null): Voice | null {
    const smp = getSample(ch.sampleId);
    if (!smp) return null;
    const sp = ch.sampler;
    if (sp.cut) for (const v of this.voices) if (v.channelId === ch.id && v.end > time) v.stop(time);
    const buf = sp.reverse ? this.reversedBuffer(smp.id, smp.buffer) : smp.buffer;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const rate = Math.pow(2, (key - sp.root + sp.pitch) / 12);
    src.playbackRate.value = rate;
    strip.bend.connect(src.detune);
    const g = this.ctx.createGain();
    const peak = vel * vel * 1.0;
    if (sp.attack > 0.001) { g.gain.setValueAtTime(0, time); g.gain.linearRampToValueAtTime(peak, time + sp.attack); }
    else g.gain.setValueAtTime(peak, time);
    src.connect(g).connect(strip.input);
    const offset = sp.startOffset * buf.duration;
    const natural = (buf.duration - offset) / rate;
    let end = time + natural;
    src.start(time, offset);
    const rel = Math.max(0.005, sp.release);
    if (dur != null && dur < natural) {
      g.gain.setValueAtTime(peak, time + Math.max(dur, sp.attack));
      g.gain.setTargetAtTime(0, time + Math.max(dur, sp.attack), rel / 4);
      end = time + dur + rel;
      src.stop(end + 0.05);
    }
    const voice: Voice = {
      channelId: ch.id, key, end,
      stop: (t: number) => {
        if (t >= voice.end) return;
        try { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.setTargetAtTime(0, t, 0.008); src.stop(t + 0.06); } catch { /* */ }
        voice.end = t;
      },
    };
    src.onended = () => { try { g.disconnect(); strip.bend.disconnect(src.detune); } catch { /* */ } };
    this.voices.push(voice);
    return voice;
  }

  private synthVoice(ch: Channel, strip: ChannelStrip, key: number, vel: number, time: number, dur: number | null): Voice {
    const sy = ch.synth;
    const ctx = this.ctx;
    const freq = 440 * Math.pow(2, (key - 69) / 12);
    const filt = ctx.createBiquadFilter(); filt.type = 'lowpass'; filt.Q.value = sy.resonance;
    const vca = ctx.createGain();
    const cutoff = this.chanCutoff.get(ch.id) ?? sy.cutoff;
    const envPeak = Math.min(20000, cutoff + sy.filterEnv * 8000);
    filt.frequency.value = envPeak; filt.frequency.setValueAtTime(envPeak, time);
    filt.frequency.setTargetAtTime(cutoff, time + sy.attack, Math.max(0.01, sy.decay) / 3);
    const oscs: OscillatorNode[] = [];
    const sum = ctx.createGain(); sum.gain.value = 0.35;
    const prev = this.lastNoteFreq.get(ch.id);
    for (const o of sy.osc) {
      if (o.level <= 0) continue;
      const osc = ctx.createOscillator(); osc.type = o.wave;
      const f = freq * Math.pow(2, o.coarse / 12);
      // valor intrínseco además del evento: Chromium usa el valor por defecto (440 Hz) hasta el final del primer bloque
      // de 128 muestras si solo hay un setValueAtTime en el instante de inicio (chirrido y fase distinta al arrancar)
      if (sy.glide > 0 && prev) { const f0 = prev * Math.pow(2, o.coarse / 12); osc.frequency.value = f0; osc.frequency.setValueAtTime(f0, time); osc.frequency.exponentialRampToValueAtTime(f, time + sy.glide); }
      else { osc.frequency.value = f; osc.frequency.setValueAtTime(f, time); }
      osc.detune.value = o.fine;
      strip.bend.connect(osc.detune);
      const lg = ctx.createGain(); lg.gain.value = o.level;
      osc.connect(lg).connect(sum);
      oscs.push(osc);
    }
    this.lastNoteFreq.set(ch.id, freq);
    sum.connect(filt).connect(vca).connect(strip.input);
    const peak = vel * vel;
    const a = Math.max(0.001, sy.attack), d = Math.max(0.005, sy.decay), s = sy.sustain, r = Math.max(0.01, sy.release);
    vca.gain.setValueAtTime(0, time);
    vca.gain.linearRampToValueAtTime(peak, time + a);
    vca.gain.setTargetAtTime(peak * s, time + a, d / 3);
    const gate = dur ?? 0.25;
    const offT = time + Math.max(gate, 0.005);
    vca.gain.cancelScheduledValues(offT);
    // al soltar: desde el valor aproximado en ese instante
    const levelAtOff = gate < a ? peak * (gate / a) : peak * s + (peak - peak * s) * Math.exp(-(gate - a) / (d / 3));
    vca.gain.setValueAtTime(levelAtOff, offT);
    vca.gain.setTargetAtTime(0, offT, r / 4);
    const end = offT + r * 1.5;
    oscs.forEach((o) => { o.start(time); o.stop(end); });
    const voice: Voice = {
      channelId: ch.id, key, end,
      stop: (t: number) => {
        if (t >= voice.end) return;
        try { vca.gain.cancelScheduledValues(t); vca.gain.setValueAtTime(vca.gain.value, t); vca.gain.setTargetAtTime(0, t, 0.01); oscs.forEach((o) => o.stop(t + 0.08)); } catch { /* */ }
        voice.end = t;
      },
    };
    if (oscs[0]) oscs[0].onended = () => { try { sum.disconnect(); filt.disconnect(); vca.disconnect(); oscs.forEach((o) => strip.bend.disconnect(o.detune)); } catch { /* */ } };
    this.voices.push(voice);
    return voice;
  }

  /** Reproduce un sample directamente en una pista del mixer (clips de audio / previsualización). */
  playSample(sampleId: string, time: number, offsetSec: number, durSec: number | null, track: number, gain = 1, rate = 1) {
    const smp = getSample(sampleId);
    const dst = this.strips.get(track)?.input ?? this.strips.get(0)?.input;
    if (!smp || !dst) return null;
    const src = this.ctx.createBufferSource(); src.buffer = smp.buffer;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain(); g.gain.value = gain;
    src.connect(g).connect(dst);
    const off = Math.max(0, offsetSec);
    if (off >= smp.buffer.duration) return null;
    src.start(time, off);
    const natural = (smp.buffer.duration - off) / rate;
    const d = durSec == null ? natural : Math.min(natural, durSec);
    if (durSec != null && durSec < natural) { g.gain.setValueAtTime(gain, time + Math.max(0, d - 0.005)); g.gain.linearRampToValueAtTime(0, time + d); src.stop(time + d + 0.01); }
    const voice: Voice = {
      channelId: 'audio', key: 0, end: time + d,
      stop: (t: number) => { if (t >= voice.end) return; try { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + 0.01); src.stop(t + 0.02); } catch { /* */ } voice.end = t; },
    };
    src.onended = () => { try { g.disconnect(); } catch { /* */ } };
    this.voices.push(voice);
    return voice;
  }

  stopAll(t = this.ctx.currentTime) {
    for (const v of this.voices) v.stop(t);
    this.voices = [];
    this.chBridges.forEach((x) => x.b.allNotesOff(t));
  }
}

/** Efecto nativo en un slot del mixer: plugin (vía puente) con mezcla seca/húmeda alineada en el tiempo. */
export class NativeFx implements FxInstance {
  type = 'plugin' as const;
  input: GainNode; output: GainNode;
  private dry: GainNode; private wet: GainNode; private dryDelay: DelayNode;
  constructor(ctx: BaseAudioContext, public ref: string, public bridge: Bridge) {
    this.input = ctx.createGain(); this.output = ctx.createGain();
    this.dry = ctx.createGain(); this.wet = ctx.createGain();
    this.dryDelay = ctx.createDelay(2);
    this.input.connect(bridge.input); bridge.output.connect(this.wet).connect(this.output);
    this.input.connect(this.dryDelay).connect(this.dry).connect(this.output);
    this.dryDelay.delayTime.value = bridge.latency / ctx.sampleRate;
    void bridge.ready.then(() => { this.dryDelay.delayTime.value = bridge.latency / ctx.sampleRate; });
    const prev = bridge.onLatency;
    bridge.onLatency = () => { this.dryDelay.delayTime.setValueAtTime(bridge.latency / ctx.sampleRate, ctx.currentTime); prev?.(); };
  }
  setParam() { /* los parámetros del plugin van por la automatización 'pl:' */ }
  setMix(mix: number, time: number) { smooth12(this.wet.gain, mix, time); smooth12(this.dry.gain, 1 - mix, time); }
  setTempo() { /* el tempo llega al plugin por su propio reloj */ }
  dispose() { this.bridge.dispose(); try { this.input.disconnect(); this.output.disconnect(); this.dry.disconnect(); this.wet.disconnect(); this.dryDelay.disconnect(); } catch { /* */ } }
}
