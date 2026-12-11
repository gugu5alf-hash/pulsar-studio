// Grabación de audio integrada: entrada -> ganancia -> (medidores, monitorización por la pista del mixer)
// -> AudioWorklet que captura PCM con precisión de muestra, sincronizado con el transporte.
// Al detener o pausar, la toma se convierte en un sample del proyecto y en un clip de la Playlist.
import { create } from 'zustand';
import { engine } from './engine';
import { encodeWav } from './render';
import { getState, mutate, setState, toast, hint, useStore } from '../state/store';
import { addUserSampleRaw } from '../project/io';
import { uid } from '../util/misc';
import { PPQ, beatTicks } from '../state/types';
import { tickAfterSeconds } from './tempo';
import * as nat from '../native/engineNative';

/** Con el motor nativo la entrada es la del dispositivo de audio (ASIO/WASAPI/CoreAudio/ALSA/JACK) y la captura la hace pulsar-host. */
const isNative = () => engine.backend === 'native';

export interface InputDevice { deviceId: string; label: string }

interface RecState {
  devices: InputDevice[];
  deviceId: string;
  channels: 1 | 2;
  gainDb: number;
  monitor: boolean;
  countIn: boolean;
  track: number; // pista de la Playlist destino
  status: 'closed' | 'opening' | 'ready' | 'countin' | 'recording' | 'paused' | 'error';
  error: string;
  countdown: number;
  takeSeconds: number;
  clip: boolean;
  latencyMs: number; // compensación aplicada a la toma actual
}

const PREF = 'pulsar.rec.v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(PREF) ?? '{}'); } catch { return {}; } })();

export const useRec = create<RecState>(() => ({
  devices: [], deviceId: saved.deviceId ?? 'default', channels: saved.channels ?? 1, gainDb: saved.gainDb ?? 0,
  monitor: saved.monitor ?? false, countIn: saved.countIn ?? true, track: 0,
  status: 'closed', error: '', countdown: 0, takeSeconds: 0, clip: false, latencyMs: 0,
}));
useRec.subscribe((s) => {
  try { localStorage.setItem(PREF, JSON.stringify({ deviceId: s.deviceId, channels: s.channels, gainDb: s.gainDb, monitor: s.monitor, countIn: s.countIn })); } catch { /* */ }
});

const WORKLET = `
class PulsarRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rec = false; this.startAt = 0; this.ch = 1; this.buf = []; this.count = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'start') { this.rec = true; this.startAt = m.atFrame; this.ch = m.channels; }
      else if (m.cmd === 'stop') { this.flush(); this.rec = false; this.port.postMessage({ type: 'stopped' }); }
    };
  }
  flush() { if (this.buf.length) { this.port.postMessage({ type: 'data', chunks: this.buf }); this.buf = []; this.count = 0; } }
  process(inputs) {
    const inp = inputs[0];
    if (this.rec && inp && inp.length) {
      const n = inp[0].length;
      let from = 0;
      if (currentFrame + n <= this.startAt) return true;
      if (currentFrame < this.startAt) from = this.startAt - currentFrame;
      const chans = [];
      for (let c = 0; c < this.ch; c++) {
        const src = inp[Math.min(c, inp.length - 1)];
        chans.push(src.slice(from));
      }
      this.buf.push(chans); this.count += n - from;
      if (this.count >= 4096) this.flush();
    }
    return true;
  }
}
registerProcessor('pulsar-recorder', PulsarRecorder);
`;

class Recorder {
  stream: MediaStream | null = null;
  src: MediaStreamAudioSourceNode | null = null;
  gain: GainNode | null = null;
  monitorGain: GainNode | null = null;
  anL: AnalyserNode | null = null;
  anR: AnalyserNode | null = null;
  node: AudioWorkletNode | null = null;
  moduleLoaded = false;
  chunks: Float32Array[][] = [];
  frames = 0;
  peaks: number[] = []; // picos por bloque para la forma de onda en vivo
  takeTick = 0;
  takeStartTime = 0;
  monitorTarget = -1;
  countTimer: any = null;

  async refreshDevices() {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const devices = all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Entrada ${i + 1}` }));
      useRec.setState({ devices });
    } catch { /* */ }
  }

  async open() {
    if (isNative()) {
      this.close(false);
      if (!nat.nativeInputAvailable()) { useRec.setState({ status: 'error', error: 'El dispositivo de audio no tiene entrada: elígela en Preferencias → Motor de audio → Entrada' }); return; }
      this.nativeOpen = true;
      this.applyMonitor();
      useRec.setState({ status: 'ready', error: '' });
      return;
    }
    const ctx = engine.ensure();
    const st = useRec.getState();
    useRec.setState({ status: 'opening', error: '' });
    try {
      if (!this.moduleLoaded) {
        await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
        this.moduleLoaded = true;
      }
      this.close(false);
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: st.deviceId && st.deviceId !== 'default' ? { exact: st.deviceId } : undefined,
          channelCount: { ideal: st.channels }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          sampleRate: { ideal: ctx.sampleRate }, latency: { ideal: 0 } as any,
        } as MediaTrackConstraints,
      });
      this.src = ctx.createMediaStreamSource(this.stream);
      this.gain = ctx.createGain();
      this.gain.gain.value = Math.pow(10, st.gainDb / 20);
      this.gain.channelCountMode = 'explicit'; this.gain.channelCount = 2; // mono se duplica a L/R
      this.src.connect(this.gain);
      const sp = ctx.createChannelSplitter(2);
      this.anL = ctx.createAnalyser(); this.anR = ctx.createAnalyser();
      this.anL.fftSize = this.anR.fftSize = 1024;
      this.gain.connect(sp); sp.connect(this.anL, 0); sp.connect(this.anR, 1);
      this.node = new AudioWorkletNode(ctx, 'pulsar-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
      this.gain.connect(this.node);
      this.node.port.onmessage = (e) => this.onData(e.data);
      this.monitorGain = ctx.createGain();
      this.gain.connect(this.monitorGain);
      this.applyMonitor();
      useRec.setState({ status: 'ready' });
      await this.refreshDevices();
    } catch (e: any) {
      useRec.setState({ status: 'error', error: e?.name === 'NotAllowedError' ? 'Permiso de micrófono denegado' : String(e?.message ?? e) });
    }
  }

  nativeOpen = false;
  close(updateState = true) {
    if (useRec.getState().status === 'recording') void this.stop();
    if (this.nativeOpen) { this.nativeOpen = false; nat.inputMonitor(false, 0, 1); }
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.src?.disconnect(); this.gain?.disconnect(); this.monitorGain?.disconnect(); this.node?.disconnect(); } catch { /* */ }
    this.stream = null; this.src = null; this.node = null;
    if (updateState) useRec.setState({ status: 'closed' });
  }

  setGain(db: number) { useRec.setState({ gainDb: db }); if (this.nativeOpen) this.applyMonitor(); if (this.gain) this.gain.gain.setTargetAtTime(Math.pow(10, db / 20), this.gain.context.currentTime, 0.01); }

  /** La monitorización pasa por la pista del mixer de la pista destino (con sus efectos). */
  applyMonitor() {
    const st = useRec.getState();
    const mixerId = getState().project.tracks[st.track]?.mixer ?? 0;
    if (this.nativeOpen) { nat.inputMonitor(st.monitor, mixerId, Math.pow(10, st.gainDb / 20)); this.monitorTarget = mixerId; return; }
    if (!this.monitorGain) return;
    try { this.monitorGain.disconnect(); } catch { /* */ }
    const dst = engine.webGraph?.strip(mixerId)?.input;
    if (dst) this.monitorGain.connect(dst);
    this.monitorGain.gain.value = st.monitor ? 1 : 0;
    this.monitorTarget = mixerId;
  }

  meter(): [number, number] {
    if (this.nativeOpen) {
      const m = nat.useAudioDevice.getState().meters?.in ?? [0, 0];
      if ((m[0] >= 0.999 || m[1] >= 0.999) && !useRec.getState().clip) useRec.setState({ clip: true });
      return [m[0], m[1]];
    }
    if (!this.anL || !this.anR) return [0, 0];
    const b = new Float32Array(this.anL.fftSize);
    const pk = (a: AnalyserNode) => { a.getFloatTimeDomainData(b); let m = 0; for (let i = 0; i < b.length; i++) m = Math.max(m, Math.abs(b[i])); return m; };
    const l = pk(this.anL), r = pk(this.anR);
    if ((l >= 0.999 || r >= 0.999) && !useRec.getState().clip) useRec.setState({ clip: true });
    return [l, r];
  }

  latencySeconds(): number {
    const ms = getState().prefs.latencyMs;
    if (ms >= 0) return ms / 1000;
    if (isNative()) { const c = nat.useAudioDevice.getState().current; const sr = c?.sampleRate ?? 48000; return ((c?.inputLatency ?? 0) + (c?.outputLatency ?? 0)) / sr; }
    const c = engine.ctx!;
    return (c.baseLatency || 0) + ((c as any).outputLatency || 0);
  }

  /** Inicia la grabación (con cuenta atrás opcional) sincronizada con el transporte. */
  async record() {
    const st = useRec.getState();
    if (st.status === 'closed' || st.status === 'error') await this.open();
    if (!this.nativeOpen && (!this.node || !engine.ctx)) return;
    if (useRec.getState().status === 'recording' || useRec.getState().status === 'countin') return;
    const native = this.nativeOpen;
    const ctx = engine.ensure();
    setState({ mode: 'song' });
    this.chunks = []; this.frames = 0; this.peaks = [];
    const lat = this.latencySeconds();
    useRec.setState({ latencyMs: Math.round(lat * 1000), clip: false });

    const begin = () => {
      let startTime: number;
      engine.openEnded = true;
      if (!engine.playing) {
        engine.play();
        startTime = engine.anchors[0].time;
        this.takeTick = engine.anchors[0].tick;
      } else {
        startTime = engine.now() + 0.05;
        this.takeTick = engine.tickAtTime(startTime);
      }
      this.takeStartTime = startTime;
      this.takeLat = lat;
      // compensación de latencia: lo que el intérprete tocó al oír `startTime` llega `lat` segundos después
      if (native) void nat.recordStart().catch((e) => { toast('No se pudo grabar: ' + (e?.message ?? e)); void this.stop(); });
      else this.node!.port.postMessage({ cmd: 'start', atFrame: Math.round((startTime + lat) * ctx.sampleRate), channels: useRec.getState().channels });
      useRec.setState({ status: 'recording', countdown: 0, takeSeconds: 0 });
      hint(`Grabando en ${getState().project.tracks[useRec.getState().track]?.name}…`);
    };

    if (st.countIn && !engine.playing && native) {
      // cuenta atrás con el clic del metrónomo del motor nativo
      const p = getState().project;
      const beats = p.timeSig[0];
      const spb = (60 / p.bpm) * (beatTicks(p) / PPQ);
      const t0 = engine.now() + 0.1;
      for (let i = 0; i < beats; i++) engine.nativeGraph?.click(t0 + i * spb, i === 0, 0.7);
      useRec.setState({ status: 'countin', countdown: beats });
      let n = beats;
      const tick = () => { n--; if (n <= 0) { begin(); return; } useRec.setState({ countdown: n }); this.countTimer = setTimeout(tick, spb * 1000); };
      this.countTimer = setTimeout(tick, (t0 - engine.now() + spb) * 1000 - 60);
    } else if (st.countIn && !engine.playing) {
      // cuenta atrás de un compás con clics del metrónomo
      const p = getState().project;
      const beats = p.timeSig[0];
      const spb = (60 / p.bpm) * (beatTicks(p) / PPQ);
      const t0 = ctx.currentTime + 0.1;
      for (let i = 0; i < beats; i++) {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = i === 0 ? 1760 : 1175;
        g.gain.setValueAtTime(0.4, t0 + i * spb); g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * spb + 0.05);
        o.connect(g).connect(ctx.destination); o.start(t0 + i * spb); o.stop(t0 + i * spb + 0.06);
      }
      useRec.setState({ status: 'countin', countdown: beats });
      let n = beats;
      const tick = () => {
        n--;
        if (n <= 0) { begin(); return; }
        useRec.setState({ countdown: n });
        this.countTimer = setTimeout(tick, spb * 1000);
      };
      this.countTimer = setTimeout(tick, (t0 - ctx.currentTime + spb) * 1000 - 60);
    } else begin();
  }

  private onData(m: any) {
    if (m.type === 'data') {
      for (const c of m.chunks as Float32Array[][]) {
        this.chunks.push(c);
        this.frames += c[0].length;
        let pk = 0; for (const ch of c) for (let i = 0; i < ch.length; i++) pk = Math.max(pk, Math.abs(ch[i]));
        this.peaks.push(pk);
      }
      useRec.setState({ takeSeconds: this.frames / (engine.ctx?.sampleRate ?? 44100) });
    } else if (m.type === 'stopped') {
      this.stopResolve?.();
    }
  }
  private maxFrames = 0;
  private takeLat = 0;
  private stopResolve: (() => void) | null = null;

  /** Pausa: detiene transporte y captura y guarda la toma; Grabar de nuevo continúa desde ahí. */
  async pause() { await this.finish(true); }
  async stop() { await this.finish(false); }

  /** Si el transporte se detiene o pausa desde fuera (barra superior, Espacio), la toma se cierra igual. */
  private finishing = false;
  watchTransport() {
    useStore.subscribe((s, prev) => {
      if (s.playState === prev.playState || s.playState === 'playing' || this.finishing) return;
      const st = useRec.getState().status;
      if (st === 'recording' || st === 'countin') void this.finish(s.playState === 'paused');
    });
  }

  private async finish(pause: boolean) {
    if (this.finishing) return;
    this.finishing = true;
    try { await this.finishInner(pause); } finally { this.finishing = false; }
  }
  private async finishInner(pause: boolean) {
    clearTimeout(this.countTimer);
    const st = useRec.getState();
    if (st.status === 'countin') { useRec.setState({ status: 'ready', countdown: 0 }); return; }
    if (st.status !== 'recording' || (!this.node && !this.nativeOpen)) return;
    if (this.nativeOpen) { await this.finishNative(pause); return; }
    // la toma termina en el instante en que se pidió parar (lo capturado después se recorta)
    const sr = engine.ctx!.sampleRate;
    this.maxFrames = Math.max(0, Math.round((engine.ctx!.currentTime - this.takeStartTime) * sr));
    await new Promise<void>((res) => { this.stopResolve = res; this.node!.port.postMessage({ cmd: 'stop' }); setTimeout(res, 500); });
    engine.openEnded = false;
    if (pause) engine.pause(); else engine.stop();
    useRec.setState({ status: this.stream ? (pause ? 'paused' : 'ready') : 'closed' });
    hint('');
    await this.commitTake();
  }

  private async finishNative(pause: boolean) {
    const endTime = engine.now();
    const take = await nat.recordStop(useRec.getState().channels).catch((e) => { toast('Error al recoger la toma: ' + (e?.message ?? e)); return null; });
    engine.openEnded = false;
    if (pause) engine.pause(); else engine.stop();
    useRec.setState({ status: pause ? 'paused' : 'ready' });
    hint('');
    if (!take || !take.data.length) return;
    if (take.overflow > 0) toast(`Aviso: se perdieron ${take.overflow} muestras de la entrada (la interfaz no vació la captura a tiempo)`);
    // alinear: la toma empieza en el frame `startFrame` del motor; queremos desde (inicio + latencia)
    const sr = take.sr;
    const from = Math.round((this.takeStartTime + this.takeLat) * sr) - take.startFrame;
    const len = Math.max(0, Math.round((endTime - this.takeStartTime) * sr));
    this.chunks = [take.data.map((c) => { const o = new Float32Array(len); if (from >= 0) o.set(c.subarray(from, from + len)); else o.set(c.subarray(0, Math.max(0, len + from)), -from); return o; })];
    this.frames = len; this.maxFrames = len;
    await this.commitTake(sr);
  }

  private async commitTake(rate?: number) {
    const ctx = engine.ensure();
    const sampleRate = rate ?? ctx.sampleRate;
    if (this.frames < sampleRate * 0.05) { toast('Toma demasiado corta: descartada'); return; }
    const chs = useRec.getState().channels;
    const frames = Math.min(this.frames, this.maxFrames || this.frames);
    if (frames < sampleRate * 0.05) { toast('Toma demasiado corta: descartada'); return; }
    const buf = new AudioBuffer({ numberOfChannels: chs, length: frames, sampleRate });
    for (let c = 0; c < chs; c++) {
      const out = buf.getChannelData(c);
      let o = 0;
      for (const chunk of this.chunks) { if (o >= frames) break; const src = chunk[Math.min(c, chunk.length - 1)]; out.set(src.length > frames - o ? src.subarray(0, frames - o) : src, o); o += src.length; }
    }
    this.chunks = [];
    const p = getState().project;
    const track = useRec.getState().track;
    const takeNo = p.clips.filter((c) => c.recorded).length + 1;
    const name = `${p.tracks[track]?.name ?? 'Audio'} · toma ${takeNo}`;
    const wav = await encodeWav(buf, 24).arrayBuffer();
    const ref = await addUserSampleRaw(wav, name, 'audio/wav');
    const len = Math.max(1, Math.round(tickAfterSeconds(p, this.takeTick, buf.duration) - this.takeTick));
    mutate('Grabar audio', (d) => {
      d.samples.push(ref);
      d.clips.push({ id: uid('clip'), kind: 'audio', track, start: Math.round(this.takeTick), length: len, offset: 0, sampleId: ref.id, recorded: true });
    });
    setState({ clipSource: { kind: 'audio', id: ref.id } });
    toast(`Toma grabada: ${name} (${buf.duration.toFixed(1)} s)`);
  }
}

export const recorder = new Recorder();
// motor nativo: duración y forma de onda de la toma a partir de los medidores del motor (30 Hz)
nat.useAudioDevice.subscribe((d) => {
  if (!recorder.nativeOpen || useRec.getState().status !== 'recording' || !d.meters) return;
  recorder.peaks.push(Math.max(d.meters.in[0], d.meters.in[1]));
  useRec.setState({ takeSeconds: d.meters.recTotal / (d.meters.sr || 48000) });
});
recorder.watchTransport();
