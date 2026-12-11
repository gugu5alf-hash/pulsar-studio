// Plugins nativos (VST3 / AudioUnit) en la app de escritorio.
// La app web no los tiene: window.pulsarNative sólo existe dentro de Electron con pulsar-host disponible.
// Nada aquí simula un plugin: sin host, los canales/efectos nativos quedan en silencio y la interfaz lo indica.
import { create } from 'zustand';
import type { NativePluginDesc, PluginInstance, Project } from '../state/types';
import { Bridge, type BridgeTransport } from './bridge';

interface NativeApi {
  info(): Promise<{ available: boolean; bin?: string; error?: string; hello?: { formats: string[]; version: string; juce: string; platform: string } }>;
  invoke(cmd: string, args?: Record<string, unknown>): Promise<any>;
  onEvent(cb: (msg: any) => void): void;
}
const api = (): NativeApi | undefined => (window as any).pulsarNative;

export interface NativeParam { index: number; name: string; value: number; def: number; text: string; label: string; steps: number; automatable: boolean }

interface NativeState {
  desktop: boolean; // dentro de la app de escritorio
  available: boolean; // pulsar-host en marcha
  error: string;
  info: { formats: string[]; version: string; juce: string; platform: string } | null;
  scanning: boolean;
  progress: { done: number; total: number; file: string } | null;
  list: NativePluginDesc[];
  failed: string[];
  extraPaths: string[];
  params: Record<string, NativeParam[]>; // por PluginInstance.id
  latency: Record<string, number>;
  editorOpen: Record<string, boolean>;
  status: Record<string, 'loading' | 'ready' | 'error'>;
  statusMsg: Record<string, string>;
}

const LS = 'pulsar.native.v1';
const saved = (() => { try { return JSON.parse(localStorage.getItem(LS) ?? '{}'); } catch { return {}; } })();

export const useNative = create<NativeState>(() => ({
  desktop: !!api(), available: false, error: '', info: null, scanning: false, progress: null,
  list: saved.list ?? [], failed: saved.failed ?? [], extraPaths: saved.extraPaths ?? [],
  params: {}, latency: {}, editorOpen: {}, status: {}, statusMsg: {},
}));
useNative.subscribe((s) => { try { localStorage.setItem(LS, JSON.stringify({ list: s.list, failed: s.failed, extraPaths: s.extraPaths })); } catch { /* */ } });

// ------------------------------------------------------------------ transporte de audio
let port: MessagePort | null = null;
const byInst = new Map<number, Set<Bridge>>();
const transport: BridgeTransport = {
  send(ab) { port?.postMessage(ab); },
  register(inst, b) { let s = byInst.get(inst); if (!s) byInst.set(inst, (s = new Set())); s.add(b); },
  unregister(inst, b) { byInst.get(inst)?.delete(b); },
  openDirect(inst) {
    const a = api() as any;
    if (!a?.openPort) return Promise.resolve(null);
    return new Promise<MessagePort | null>((resolve) => {
      const on = (e: MessageEvent) => {
        if (e.data?.type === 'pulsar-native-direct' && e.data.inst === inst && e.ports[0]) { window.removeEventListener('message', on); clearTimeout(to); resolve(e.ports[0]); }
      };
      const to = setTimeout(() => { window.removeEventListener('message', on); resolve(null); }, 2000);
      window.addEventListener('message', on);
      a.openPort(inst);
    });
  },
};
function onAudio(ab: ArrayBuffer) {
  const dv = new DataView(ab);
  const inst = dv.getUint32(0, true), seq = dv.getUint32(4, true), frames = dv.getUint32(8, true), outCh = dv.getUint32(12, true);
  const data = new Float32Array(ab, 16, frames * outCh);
  for (const b of byInst.get(inst) ?? []) b.onResponse(seq, frames, outCh, data);
}
const portReady = new Promise<void>((resolve) => {
  window.addEventListener('message', (e) => {
    if (e.data === 'pulsar-native-port' && e.ports[0]) {
      port = e.ports[0];
      port.onmessage = (m) => {
        const d = m.data;
        if (d instanceof ArrayBuffer) onAudio(d);
        else if (ArrayBuffer.isView(d)) onAudio(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer);
      };
      port.start();
      resolve();
    }
  });
});

// ------------------------------------------------------------------ arranque
type Hooks = { getProject(): Project; setPluginState(id: string, state: string): void; setPluginValue(id: string, index: number, v: number): void; onChange(): void };
let hooks: Hooks | null = null;

export async function initNative(h: Hooks) {
  hooks = h;
  const a = api();
  if (!a) return;
  a.onEvent(onEvent);
  try {
    const info = await a.info();
    if (!info.available) { useNative.setState({ available: false, error: info.error ?? 'No se encontró pulsar-host' }); return; }
    await Promise.race([portReady, new Promise((r) => setTimeout(r, 3000))]);
    useNative.setState({ available: !!port, info: info.hello ?? null, error: port ? '' : 'No se pudo abrir el canal de audio con pulsar-host' });
  } catch (e: any) { useNative.setState({ available: false, error: String(e?.message ?? e) }); }
}

let captureTimer = 0;
function onEvent(m: any) {
  if (m.event === 'scanProgress') { useNative.setState({ progress: { done: m.done, total: m.total, file: m.file } }); return; }
  if (m.event === 'hostExit') { useNative.setState({ available: false, error: 'pulsar-host se cerró inesperadamente (¿un plugin falló?). Reinicia la app para recuperarlo.' }); live.clear(); return; }
  const ref = refOfInst.get(m.inst);
  if (!ref) return;
  if (m.event === 'param') {
    const ps = useNative.getState().params[ref];
    if (ps) useNative.setState({ params: { ...useNative.getState().params, [ref]: ps.map((p) => (p.index === m.index ? { ...p, value: m.value, text: m.text ?? p.text } : p)) } });
    hooks?.setPluginValue(ref, m.index, m.value);
    scheduleCapture();
  } else if (m.event === 'latency') {
    useNative.setState({ latency: { ...useNative.getState().latency, [ref]: m.latency } });
  } else if (m.event === 'editorClosed') {
    useNative.setState({ editorOpen: { ...useNative.getState().editorOpen, [ref]: false } });
    void captureStates();
  }
}
function scheduleCapture() { clearTimeout(captureTimer); captureTimer = window.setTimeout(() => void captureStates(), 1200); }

// ------------------------------------------------------------------ escaneo
export async function scanPlugins() {
  const a = api(); if (!a || !useNative.getState().available) return;
  useNative.setState({ scanning: true, progress: null });
  try {
    const r = await a.invoke('scan', { paths: useNative.getState().extraPaths });
    const seen = new Set<string>();
    const list = (r.plugins as NativePluginDesc[]).filter((d) => !seen.has(d.id) && !!seen.add(d.id)).sort((x, y) => x.name.localeCompare(y.name));
    useNative.setState({ list, failed: r.failed ?? [] });
  } finally { useNative.setState({ scanning: false, progress: null }); }
}

// ------------------------------------------------------------------ instancias
let nextInst = 1;
const live = new Map<string, Promise<{ inst: number; latency: number; transport: BridgeTransport } | null>>(); // PluginInstance.id -> instancia en vivo
const liveInst = new Map<string, number>();
const refOfInst = new Map<number, string>();
const liveRate = new Map<string, number>();

const isMidiCcProxy = (n: string) => /^MIDI CC \d+\|\d+$/.test(n); // parámetros que JUCE genera para VST3 (no son del plugin)
function filterParams(ps: NativeParam[]) { return ps.filter((p) => !isMidiCcProxy(p.name)); }

async function createInstance(pi: PluginInstance, sampleRate: number, blockSize: number, state: string | undefined, forRef: string | null) {
  const a = api();
  if (!a || !useNative.getState().available || !pi.desc) return null;
  const inst = nextInst++;
  const info = await a.invoke('create', { inst, desc: pi.desc, sampleRate, blockSize, engine: ENGINE_MODE.on });
  let params: NativeParam[] = info.params;
  if (state) { try { params = await a.invoke('setState', { inst, data: state }); } catch { /* estado incompatible: se queda el predeterminado */ } }
  if (forRef) {
    refOfInst.set(inst, forRef);
    useNative.setState((s) => ({ params: { ...s.params, [forRef]: filterParams(params) }, latency: { ...s.latency, [forRef]: info.latency } }));
  }
  return { inst, latency: info.latency as number, transport };
}

/** Instancia en vivo de un plugin del proyecto (se crea la primera vez). */
export function liveInstance(ref: string, sampleRate: number) {
  const pi = hooks?.getProject().plugins.find((x) => x.id === ref);
  if (!pi) return Promise.resolve(null);
  let pr = live.get(ref);
  if (pr && liveRate.get(ref) !== sampleRate) {
    // el motor cambió de frecuencia de muestreo
    const old = liveInst.get(ref);
    if (old != null) void api()?.invoke('prepare', { inst: old, sampleRate, blockSize: LIVE_B }).catch(() => {});
    liveRate.set(ref, sampleRate);
  }
  if (!pr) {
    useNative.setState((s) => ({ status: { ...s.status, [ref]: 'loading' } }));
    pr = createInstance(pi, sampleRate, LIVE_B, pi.state, ref).then((r) => {
      if (r) liveInst.set(ref, r.inst);
      useNative.setState((s) => ({ status: { ...s.status, [ref]: r ? 'ready' : 'error' }, statusMsg: { ...s.statusMsg, [ref]: r ? '' : (useNative.getState().available ? 'no se pudo crear' : 'plugins nativos no disponibles aquí') } }));
      return r;
    }).catch((e) => {
      useNative.setState((s) => ({ status: { ...s.status, [ref]: 'error' }, statusMsg: { ...s.statusMsg, [ref]: String(e?.message ?? e) } }));
      return null;
    });
    live.set(ref, pr);
    liveRate.set(ref, sampleRate);
  }
  return pr;
}

/** Destruye las instancias en vivo que ya no están en el proyecto. */
export function syncLiveInstances(p: Project) {
  const ids = new Set(p.plugins.map((x) => x.id));
  for (const [ref, pr] of live) {
    if (ids.has(ref)) continue;
    live.delete(ref);
    void pr.then((r) => { if (r) { refOfInst.delete(r.inst); liveInst.delete(ref); void api()?.invoke('destroy', { inst: r.inst }); } });
  }
}

/** Guarda en el proyecto el estado actual de cada plugin (antes de guardar o exportar). */
export async function captureStates() {
  const a = api(); if (!a || !hooks) return;
  for (const [ref, inst] of liveInst) {
    try { const st = await a.invoke('getState', { inst }); if (typeof st === 'string') hooks.setPluginState(ref, st); } catch { /* */ }
  }
}

export async function setNativeParam(ref: string, index: number, value: number) {
  const inst = liveInst.get(ref);
  hooks?.setPluginValue(ref, index, value);
  if (inst == null) return;
  const text = await api()?.invoke('setParam', { inst, index, value }).catch(() => null);
  const ps = useNative.getState().params[ref];
  if (ps) useNative.setState({ params: { ...useNative.getState().params, [ref]: ps.map((p) => (p.index === index ? { ...p, value, text: text ?? p.text } : p)) } });
  scheduleCapture();
}

export async function openEditor(ref: string) {
  const inst = liveInst.get(ref) ?? (await liveInstance(ref, LIVE_SR_HINT.v))?.inst;
  if (inst == null) throw new Error(useNative.getState().statusMsg[ref] || 'el plugin no está cargado');
  await api()!.invoke('openEditor', { inst });
  useNative.setState((s) => ({ editorOpen: { ...s.editorOpen, [ref]: true } }));
}
export async function closeEditor(ref: string) {
  const inst = liveInst.get(ref); if (inst == null) return;
  await api()?.invoke('closeEditor', { inst });
  useNative.setState((s) => ({ editorOpen: { ...s.editorOpen, [ref]: false } }));
  void captureStates();
}
export const LIVE_SR_HINT = { v: 44100 };
/** Con el motor nativo los plugins se procesan dentro del host (sin puente); el host usa la frecuencia del dispositivo. */
export const ENGINE_MODE = { on: false };
/** Id de la instancia en vivo de un plugin, si ya existe. */
export function liveInstId(ref: string) { return liveInst.get(ref); }
export function nativeApi() { return api(); }

// ------------------------------------------------------------------ resolutores para el grafo
// En vivo: bloques de 128 muestras (un "render quantum") con canal directo worklet <-> host.
// D se elige según el tamaño del buffer de audio del sistema (los quanta se procesan a ráfagas de ese tamaño)
// y el puente lo amplía solo si falta algún bloque.
export const LIVE_B = 128;
export function liveBlocks(ctx: BaseAudioContext) {
  const base = (ctx as AudioContext).baseLatency ?? 0.01;
  const burst = Math.ceil((base * ctx.sampleRate) / LIVE_B);
  return Math.max(2, Math.min(16, burst + 1));
}
export const LIVE_D = 4; // valor inicial si no hay contexto
export const OFF_B = 1024, OFF_S = 4096, OFF_D = (2 * OFF_S) / OFF_B;

export interface NativeResolver {
  B: number; D: number; direct?: boolean;
  blocksFor?(ctx: BaseAudioContext): number;
  instFor(ref: string, ctx: BaseAudioContext): Promise<{ inst: number; latency: number; transport: BridgeTransport } | null>;
  latencyOf(ref: string): number; // latencia propia del plugin (muestras)
}

export const liveResolver: NativeResolver = {
  B: LIVE_B, D: LIVE_D, direct: true, blocksFor: liveBlocks,
  instFor: (ref, ctx) => { LIVE_SR_HINT.v = ctx.sampleRate; return liveInstance(ref, ctx.sampleRate); },
  latencyOf: (ref) => useNative.getState().latency[ref] ?? 0,
};

/** ¿Usa el proyecto plugins nativos (canales o efectos activos)? */
export function usesNative(p: Project) {
  return p.channels.some((c) => c.kind === 'plugin' && c.pluginRef) || p.mixer.some((m) => m.fx.some((f) => f && f.enabled && f.type === 'plugin' && f.pluginRef));
}

/** Instancias temporales para exportar (copias con el estado actual: no interfieren con la reproducción en vivo). */
export async function offlineResolver(p: Project, sampleRate: number): Promise<{ resolver: NativeResolver; cleanup: () => void; instIds: Map<string, number> }> {
  if (!useNative.getState().available) throw new Error('Este proyecto usa plugins nativos (VST3/AU): expórtalo desde la app de escritorio con pulsar-host.');
  await captureStates();
  const proj = hooks?.getProject() ?? p;
  const made = new Map<string, { inst: number; latency: number; transport: BridgeTransport }>();
  const refs = new Set<string>();
  p.channels.forEach((c) => { if (c.kind === 'plugin' && c.pluginRef) refs.add(c.pluginRef); });
  p.mixer.forEach((m) => m.fx.forEach((f) => { if (f && f.enabled && f.type === 'plugin' && f.pluginRef) refs.add(f.pluginRef); }));
  for (const ref of refs) {
    const pi = proj.plugins.find((x) => x.id === ref) ?? p.plugins.find((x) => x.id === ref);
    if (!pi) continue;
    const r = await createInstance(pi, sampleRate, OFF_B, pi.state, null);
    if (!r) throw new Error(`No se pudo cargar el plugin "${pi.name}" para exportar`);
    made.set(ref, r);
  }
  return {
    resolver: { B: OFF_B, D: OFF_D, instFor: async (ref) => made.get(ref) ?? null, latencyOf: (ref) => made.get(ref)?.latency ?? 0 },
    instIds: new Map([...made].map(([k, v]) => [k, v.inst])),
    cleanup: () => { for (const r of made.values()) void api()?.invoke('destroy', { inst: r.inst }).catch(() => {}); },
  };
}

/** Latencia total (muestras) que los efectos nativos añaden a la mezcla, igual que la calcula el grafo (con buses). */
export function nativeMixLatency(p: Project, r: NativeResolver) { return stripLatencies(p, r).get(0) ?? 0; }

/** Latencia de salida de cada pista (muestras), con el mismo cálculo de PDC que el grafo y el motor nativo. */
export function stripLatencies(p: Project, r: NativeResolver) {
  const own = (id: number) => (p.mixer.find((m) => m.id === id)?.fx ?? []).reduce((a, f) => a + (f && f.enabled && f.type === 'plugin' && f.pluginRef ? r.B * r.D + r.latencyOf(f.pluginRef) : 0), 0);
  const memo = new Map<number, number>();
  const outOf = (id: number, depth = 0): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (depth > 64) return 0;
    let a = 0;
    for (const m of p.mixer) if (m.id !== 0 && m.id !== id && m.routes.includes(id)) a = Math.max(a, outOf(m.id, depth + 1));
    const v = a + own(id); memo.set(id, v); return v;
  };
  for (const m of p.mixer) outOf(m.id);
  return memo;
}
