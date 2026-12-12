// Motor de audio nativo (escritorio): la interfaz planifica igual que con Web Audio (playback.ts), pero en lugar
// de crear nodos manda eventos con marca de tiempo al motor JUCE de pulsar-host, que hace todo el DSP y abre el
// dispositivo de audio (ASIO, WASAPI, CoreAudio, ALSA, JACK).
import { create } from 'zustand';
import type { Channel, FxSlot, Project } from '../state/types';
import { getSample } from '../audio/samples';
import { nativeApi, liveInstance, liveInstId, useNative, ENGINE_MODE } from './native';
import type { GraphLike, VoiceLike } from '../audio/graph';
import { getDef, libApi, sampleUrl, useInstruments } from '../instruments/library';

// ------------------------------------------------------------------ instrumentos multisample (el motor lee los archivos de disco)
const nativeInst = new Map<string, Promise<void>>();
export function ensureNativeInstrument(ref: string): Promise<void> {
  let p = nativeInst.get(ref);
  if (!p) {
    p = (async () => {
      useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'loading' } }));
      const def = await getDef(ref);
      const lib = libApi(); if (!lib) throw new Error('biblioteca de escritorio no disponible');
      const jsonPath = await lib.path(sampleUrl(ref, 'instrument.json'));
      if (!jsonPath) throw new Error('ruta de la biblioteca no válida');
      const dir = jsonPath.slice(0, jsonPath.length - 'instrument.json'.length);
      const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
      const zones = def.zones.map((z) => ({ ...z, file: dir + z.sample.split('/').join(sep) }));
      const r = await api()!.invoke('engine.instrument', { instrument: { id: ref, vel2gain: def.vel2gain ?? 1, zones } });
      if (r?.warning) throw new Error(r.warning);
      useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'ready' } }));
    })();
    p.catch((e) => { nativeInst.delete(ref); useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'error' }, errors: { ...s.errors, [ref]: String(e?.message ?? e) } })); });
    nativeInst.set(ref, p);
  }
  return p;
}
export async function ensureNativeInstruments(p: Project) {
  const refs = [...new Set(p.channels.filter((c) => c.kind === 'multi' && c.instrumentId).map((c) => c.instrumentId!))];
  await Promise.all(refs.map((r) => ensureNativeInstrument(r).catch(() => null)));
}

// ------------------------------------------------------------------ estado del dispositivo
export interface DeviceType { name: string; outputs: string[]; inputs: string[]; separateIO: boolean }
export interface DeviceState {
  type?: string; output?: string; input?: string; sampleRate?: number; bufferSize?: number; rates?: number[]; sizes?: number[];
  inputChannels?: number; outputChannels?: number; inputLatency?: number; outputLatency?: number; open: boolean; hasControlPanel?: boolean;
  inputNames?: string[]; outputNames?: string[];
}
export interface AudioDeviceStore {
  types: DeviceType[]; current: DeviceState | null; error: string; active: boolean;
  meters: { frame: number; sr: number; latency: number; xruns: number; load: number; master: [number, number]; in: [number, number]; recTotal: number; noteLat?: number; noteLatIpc?: number } | null;
  settings: { type?: string; output?: string; input?: string; sampleRate?: number; bufferSize?: number };
}
const SETTINGS_KEY = 'pulsar.audioDevice.v1';
const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch { return {}; } };
export const useAudioDevice = create<AudioDeviceStore>(() => ({ types: [], current: null, error: '', active: false, meters: null, settings: loadSettings() }));

type Api = { invoke(cmd: string, args?: any): Promise<any>; notify?(cmd: string, args?: any): void; sample?(ab: ArrayBuffer): void; onRender?(cb: (ab: ArrayBuffer) => void): void; onSample?(cb: (ab: ArrayBuffer) => void): void; onEvent(cb: (m: any) => void): void };
const api = () => nativeApi() as unknown as Api | undefined;

export function nativeEngineSupported() { const a = api(); return !!(a && a.notify && a.sample && useNative.getState().available); }

export async function listDevices() {
  const a = api(); if (!a) return;
  const r = await a.invoke('engine.devices');
  useAudioDevice.setState({ types: r.types, current: r.current });
  return r;
}

/** Abre el dispositivo con la configuración guardada (o la indicada) y deja el motor listo. */
export async function openDevice(settings?: AudioDeviceStore['settings']) {
  const a = api(); if (!a) throw new Error('motor nativo no disponible');
  const st = { ...useAudioDevice.getState().settings, ...(settings ?? {}) };
  try {
    const cur: DeviceState = await a.invoke('engine.open', st);
    useAudioDevice.setState({ current: cur, error: '', active: true, settings: st });
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(st));
    clock.sr = cur.sampleRate ?? 48000;
    return cur;
  } catch (e: any) {
    useAudioDevice.setState({ error: String(e?.message ?? e) });
    throw e;
  }
}
/**
 * Arranque: abre el dispositivo con la configuración guardada. Si nunca se eligió un tipo de dispositivo y es Windows,
 * prueba primero «Windows Audio (Low Latency Mode)» (WASAPI con periodos cortos, sin driver ASIO) con un buffer de
 * unas 256 muestras (≈5 ms): el modo compartido normal usa periodos de 10 ms o más y se notaba retraso al tocar.
 * Si no se puede abrir, se usa el tipo por defecto como antes.
 */
export const LOW_LATENCY_TYPE = 'Windows Audio (Low Latency Mode)';
export async function openStartupDevice() {
  const { settings, types } = useAudioDevice.getState();
  const ll = types.find((t) => t.name === LOW_LATENCY_TYPE && t.outputs.length);
  if (settings.type || !ll) return openDevice();
  try {
    const cur = await openDevice({ type: LOW_LATENCY_TYPE });
    const target = (cur.sizes ?? []).filter((b) => b >= 256).sort((a, b) => a - b)[0];
    if (target && cur.bufferSize !== target) return await openDevice({ type: LOW_LATENCY_TYPE, bufferSize: target }).catch(() => cur);
    return cur;
  } catch {
    return openDevice({ type: types[0]?.name, bufferSize: undefined });
  }
}
export async function closeDevice() { await api()?.invoke('engine.close'); useAudioDevice.setState({ active: false }); }
export async function showControlPanel() { const r = await api()!.invoke('engine.panel'); useAudioDevice.setState({ current: r }); }

// ------------------------------------------------------------------ reloj del motor
/** Estima el reloj del dispositivo a partir de los medidores (30 Hz) y performance.now(). */
export const clock = {
  sr: 48000, frame: 0, at: 0, last: 0,
  get currentTime() {
    if (!this.at) return 0;
    const t = this.frame / this.sr + (performance.now() - this.at) / 1000;
    this.last = Math.max(this.last, t); // monótono
    return this.last;
  },
  update(frame: number, sr: number) {
    const now = performance.now();
    const est = this.at ? this.frame / this.sr + (now - this.at) / 1000 : 0;
    const real = frame / sr;
    this.sr = sr;
    // si la estimación se adelanta, se frena suavemente; si se atrasa, se corrige
    if (!this.at || Math.abs(est - real) > 0.05 || real > est) { this.frame = frame; this.at = now; }
    else { this.frame = frame + (est - real) * 0.5 * sr; this.at = now; }
  },
};

let eventsHooked = false;
const stripMeters = new Map<number, { l: number; r: number; clip: boolean; red: number }>();
function hookEvents() {
  if (eventsHooked) return; eventsHooked = true;
  api()?.onEvent((m) => {
    if (m.event === 'meters') {
      clock.update(m.frame, m.sr);
      for (const [id, l, r, clip, red] of m.strips as [number, number, number, boolean, number][]) {
        const o = stripMeters.get(id) ?? { l: 0, r: 0, clip: false, red: 0 };
        o.l = Math.max(o.l * 0.6, l); o.r = Math.max(o.r * 0.6, r); o.clip = o.clip || clip; o.red = red;
        stripMeters.set(id, o);
      }
      useAudioDevice.setState({ meters: { frame: m.frame, sr: m.sr, latency: m.latency, xruns: m.xruns, load: m.load, master: m.master, in: m.in ?? [0, 0], recTotal: m.recTotal ?? 0, noteLat: m.noteLat, noteLatIpc: m.noteLatIpc } });
    } else if (m.event === 'renderProgress') renderProgress.get(m.rid)?.(m.pct);
  });
  api()?.onRender?.((ab) => {
    const dv = new DataView(ab); const rid = dv.getUint32(0, true), nch = dv.getUint32(4, true), n = dv.getUint32(8, true);
    const r = renders.get(rid); if (!r) return;
    const f = new Float32Array(ab, 12, nch * n);
    for (let c = 0; c < nch; c++) r.parts[c].push(f.slice(c * n, (c + 1) * n));
  });
  api()?.onSample?.((ab) => {
    const s = decodeSampleFrame(ab);
    const w = sampleWaiters.get(s.id); if (w) { sampleWaiters.delete(s.id); w(s); }
  });
}

// ------------------------------------------------------------------ muestras
const uploaded = new Map<string, AudioBuffer>();
function encodeSample(id: string, buf: AudioBuffer): ArrayBuffer {
  const idb = new TextEncoder().encode(id);
  const ch = buf.numberOfChannels, n = buf.length;
  const ab = new ArrayBuffer(4 + idb.length + 16 + ch * n * 4 + 8);
  const dv = new DataView(ab);
  let o = 0;
  dv.setUint32(o, idb.length, true); o += 4;
  new Uint8Array(ab, o, idb.length).set(idb); o += idb.length;
  dv.setUint32(o, ch, true); dv.setUint32(o + 4, n, true); dv.setFloat64(o + 8, buf.sampleRate, true); o += 16;
  for (let c = 0; c < ch; c++) { new Uint8Array(ab, o, n * 4).set(new Uint8Array(buf.getChannelData(c).slice().buffer)); o += n * 4; }
  return ab.slice(0, o);
}
function decodeSampleFrame(ab: ArrayBuffer) {
  const dv = new DataView(ab); let o = 0;
  const il = dv.getUint32(o, true); o += 4;
  const id = new TextDecoder().decode(new Uint8Array(ab, o, il)); o += il;
  const ch = dv.getUint32(o, true), n = dv.getUint32(o + 4, true), sr = dv.getFloat64(o + 8, true); o += 16;
  const data: Float32Array[] = [];
  for (let c = 0; c < ch; c++) { data.push(new Float32Array(ab.slice(o, o + n * 4))); o += n * 4; }
  return { id, sr, data };
}
const sampleWaiters = new Map<string, (s: { id: string; sr: number; data: Float32Array[] }) => void>();
/** Espera la muestra que el motor devuelve (grabación). */
export function waitSample(id: string) { return new Promise<{ id: string; sr: number; data: Float32Array[] }>((r) => sampleWaiters.set(id, r)); }

/** Sube una muestra al motor si no está (o si el buffer cambió). */
export function ensureSample(id: string | undefined) {
  if (!id) return;
  const s = getSample(id); if (!s) return;
  if (uploaded.get(id) === s.buffer) return;
  uploaded.set(id, s.buffer);
  api()?.sample?.(encodeSample(id, s.buffer));
}
/** Sube un buffer suelto (instrumentos multisample). */
export function uploadBuffer(id: string, buf: AudioBuffer) {
  if (uploaded.get(id) === buf) return;
  uploaded.set(id, buf);
  api()?.sample?.(encodeSample(id, buf));
}
export function sendInstrument(instrument: unknown) { return api()!.invoke('engine.instrument', { instrument }); }

// ------------------------------------------------------------------ modelo
function fxKey(s: FxSlot) { return `${s.id}:${s.type}:${s.pluginRef ?? ''}`; }

export function buildModel(p: Project, automated: Set<string>, instOf: (ref: string) => number | undefined) {
  const anySolo = p.mixer.some((m) => m.solo && m.id !== 0);
  return {
    masterVol: p.masterVol, bpm: p.bpm, automated: [...automated],
    channels: p.channels.map((c) => ({
      id: c.id, kind: c.kind, mixer: p.mixer.some((m) => m.id === c.mixerTrack) ? c.mixerTrack : 0, vol: c.vol, pan: c.pan, mute: c.mute,
      bendRange: c.bendRange ?? 2, bend: c.bend ?? 0, sampleId: c.sampleId ?? '', instrumentId: (c as any).instrumentId ?? '',
      inst: c.kind === 'plugin' && c.pluginRef ? instOf(c.pluginRef) ?? -1 : -1,
      sampler: c.sampler, synth: c.synth,
    })),
    mixer: p.mixer.map((m) => ({
      id: m.id, vol: m.vol, pan: m.pan, gain: m.gain, muted: m.mute || (anySolo && m.id !== 0 && !m.solo), routes: m.id === 0 ? [] : m.routes,
      fx: m.fx.map((f) => (f ? { key: fxKey(f), type: f.type, enabled: f.enabled, mix: f.mix, params: f.params, inst: f.type === 'plugin' && f.pluginRef ? instOf(f.pluginRef) ?? -1 : -1 } : null)),
    })),
  };
}

// ------------------------------------------------------------------ grafo nativo (misma interfaz que AudioGraph)
interface Ev { k: string; t: number; [key: string]: unknown }

export class NativeGraph implements GraphLike {
  automated = new Set<string>();
  tempoOverride: number | null = null;
  chanCutoff = new Map<string, number>();
  bpm = 120;
  private evs: Ev[] = [];
  private flushQueued = false;
  private vid = 1;
  private lastProject: Project | null = null;
  /** offline: los eventos se acumulan para un render (no se envían). */
  constructor(public mode: 'live' | 'offline' = 'live', private instOf: (ref: string) => number | undefined = liveInstId) { hookEvents(); }

  get currentTime() { return this.mode === 'live' ? clock.currentTime : 0; }
  get sampleRate() { return clock.sr; }

  private push(e: Ev) {
    this.evs.push(e);
    if (this.mode === 'live' && !this.flushQueued) { this.flushQueued = true; queueMicrotask(() => this.flush()); }
  }
  flush() {
    this.flushQueued = false;
    if (!this.evs.length) return;
    const evs = this.evs; this.evs = [];
    // ts: reloj de pared del envío, para que el motor mida la latencia real de las notas en vivo
    api()?.notify?.('engine.ev', { evs, ts: performance.timeOrigin + performance.now() });
  }
  takeEvents() { const e = this.evs; this.evs = []; return e; }

  sync(p: Project) {
    this.lastProject = p;
    // muestras e instancias de plugins que el modelo necesita
    for (const c of p.channels) {
      if (c.kind === 'sampler') ensureSample(c.sampleId);
      if (c.kind === 'multi' && c.instrumentId) void ensureNativeInstrument(c.instrumentId).catch(() => {});
      if (c.kind === 'plugin' && c.pluginRef && this.mode === 'live' && liveInstId(c.pluginRef) == null) void liveInstance(c.pluginRef, clock.sr).then(() => this.lastProject === p && this.sendModel(p));
    }
    for (const m of p.mixer) for (const f of m.fx) if (f && f.type === 'plugin' && f.pluginRef && this.mode === 'live' && liveInstId(f.pluginRef) == null) void liveInstance(f.pluginRef, clock.sr).then(() => this.lastProject === p && this.sendModel(p));
    if (this.mode === 'live') this.sendModel(p);
  }
  model(p: Project) { return buildModel(p, this.automated, this.instOf); }
  private sendModel(p: Project) { api()?.notify?.('engine.model', { model: this.model(p) }); }

  setTempo(bpm: number) {
    if (Math.abs(this.bpm - bpm) < 0.01) return;
    this.bpm = bpm;
    this.push({ k: 'tempo', t: 0, v: bpm });
  }

  noteOn(ch: Channel, key: number, vel: number, time: number, dur: number | null): VoiceLike | null {
    const vid = this.vid++;
    if (ch.kind === 'sampler') ensureSample(ch.sampleId);
    const cutoff = this.chanCutoff.get(ch.id);
    this.push({ k: 'note', t: time, ch: ch.id, key, vel, dur: dur ?? -1, vid, ...(cutoff != null ? { cutoff } : {}) });
    // t <= 0 es "ya": el final se cuenta desde el reloj actual (si no, tras 30 s de motor la nota ya no se podría soltar)
    const voice: VoiceLike = { channelId: ch.id, key, end: (time > 0 ? time : this.currentTime) + (dur ?? 30), stop: (t: number) => { if (t >= voice.end) return; voice.end = t; this.push({ k: 'off', t, vid }); } };
    return voice;
  }

  playSample(sampleId: string, time: number, offsetSec: number, durSec: number | null, track: number, gain = 1, rate = 1): VoiceLike | null {
    ensureSample(sampleId);
    const s = getSample(sampleId); if (!s) return null;
    const vid = this.vid++;
    this.push({ k: 'sample', t: time, sid: sampleId, off: offsetSec, dur: durSec ?? -1, mixer: track, gain, rate, vid });
    const natural = (s.buffer.duration - offsetSec) / rate;
    const voice: VoiceLike = { channelId: 'audio', key: 0, end: (time > 0 ? time : this.currentTime) + (durSec == null ? natural : Math.min(natural, durSec)), stop: (t: number) => { if (t >= voice.end) return; voice.end = t; this.push({ k: 'off', t, vid }); } };
    return voice;
  }

  applyTarget(target: string, value: number, time: number, rampTo = false) {
    if (target.startsWith('ch:') && target.endsWith(':cutoff')) { this.chanCutoff.set(target.split(':')[1], value); return; }
    if (target.startsWith('pl:')) {
      // el motor trabaja con ids de instancia
      const [, ref, idx] = target.split(':');
      const inst = this.instOf(ref); if (inst == null) return;
      this.push({ k: 'param', t: time, target: `pl:${inst}:${idx}`, v: value, ramp: rampTo });
      return;
    }
    this.push({ k: 'param', t: time, target, v: value, ramp: rampTo });
  }

  pitchBend(chId: string, norm: number, time: number, ramp = false) { this.push({ k: 'bend', t: time, ch: chId, v: norm, ramp }); }
  click(time: number, accent: boolean, vol: number) { this.push({ k: 'click', t: time, accent, v: vol }); }
  stopAll(t = this.currentTime) { this.push({ k: 'stopAll', t }); }

  // medidores
  strip(id: number) {
    return {
      get clip() { return stripMeters.get(id)?.clip ?? false; },
      set clip(v: boolean) { const x = stripMeters.get(id); if (x) x.clip = v; },
      readMeter: (): [number, number] => { const x = stripMeters.get(id); if (!x) return [0, 0]; const v: [number, number] = [x.l, x.r]; x.l *= 0.85; x.r *= 0.85; return v; },
      fx: new Proxy([], { get: (_t, k) => (k === 'length' ? 8 : { type: 'compressor', reduction: () => stripMeters.get(id)?.red ?? 0 }) }) as any,
    };
  }
  bridgeInfo() { return null; }
}

// ------------------------------------------------------------------ render offline
const renders = new Map<number, { parts: Float32Array[][] }>();
const renderProgress = new Map<number, (pct: number) => void>();
let ridSeq = 1;
export async function renderNative(model: unknown, evs: Ev[], frames: number, sampleRate: number, stems: number[], plugins: number[], onProgress?: (f: number) => void) {
  hookEvents();
  const rid = ridSeq++;
  const nch = 2 + stems.length * 2;
  renders.set(rid, { parts: Array.from({ length: nch }, () => []) });
  if (onProgress) renderProgress.set(rid, (pct) => onProgress(pct / 100));
  try {
    await api()!.invoke('engine.render', { rid, model, evs, frames, sampleRate, stems, plugins });
    // los bloques llegan por otro canal: esperar a tenerlos todos
    const t0 = performance.now();
    const have = () => renders.get(rid)!.parts[0].reduce((a, p) => a + p.length, 0);
    while (have() < frames) { if (performance.now() - t0 > 20000) throw new Error('el render nativo no terminó'); await new Promise((r) => setTimeout(r, 10)); }
    return renders.get(rid)!.parts.map((ps): Float32Array<ArrayBuffer> => { const o = new Float32Array(frames); let k = 0; for (const p of ps) { o.set(p.subarray(0, Math.min(p.length, frames - k)), k); k += p.length; if (k >= frames) break; } return o; });
  } finally { renders.delete(rid); renderProgress.delete(rid); }
}

export function setEngineMode(on: boolean) { ENGINE_MODE.on = on; }

// ------------------------------------------------------------------ entrada / grabación
/** Monitorización y ganancia de la entrada del dispositivo nativo. */
export function inputMonitor(on: boolean, strip: number, gain: number) { api()?.notify?.('engine.monitor', { on, strip, gain }); }
export function nativeInputAvailable() { const c = useAudioDevice.getState().current; return !!(c?.open && (c.inputChannels ?? 0) > 0); }
/** Empieza a capturar la entrada; devuelve el frame del motor en que llegó la orden. */
export async function recordStart(): Promise<number> { return api()!.invoke('engine.record', { on: true }); }
/** Termina la captura; devuelve la toma con el frame del motor de su primera muestra. */
export async function recordStop(channels: number) {
  const sid = 'rec-' + Math.random().toString(36).slice(2);
  const wait = waitSample(sid);
  const info = await api()!.invoke('engine.record', { on: false, sid, channels });
  const smp = await wait;
  return { ...info, data: smp.data, sr: smp.sr } as { startFrame: number; frames: number; channels: number; sampleRate: number; latency: number; overflow: number; data: Float32Array[]; sr: number };
}
