// Exportación: renderiza el proyecto completo con OfflineAudioContext usando el mismo
// grafo (instrumentos, mixer, efectos, automatización) que la reproducción en vivo.
import type { Project } from '../state/types';
import { AudioGraph } from './graph';
import { prepareStretches } from './stretch';
import { usesNative, offlineResolver, nativeMixLatency, stripLatencies, OFF_S, ENGINE_MODE } from '../native/native';
import { NativeGraph, renderNative, ensureNativeInstruments } from '../native/engineNative';
import { ensureProjectInstruments } from '../instruments/library';
import { automationTargetsInSong, patternLength, songLength } from './sequence';
import { STEP_TICKS } from '../state/types';
import { fireChunk } from './playback';
import { timeline } from './tempo';

export interface RenderOpts { mode: 'song' | 'pattern'; sampleRate: number; tailSec: number; loopRange?: boolean; patternId?: string; range?: { start: number; end: number }; onProgress?: (f: number) => void }

export async function renderProject(p: Project, o: RenderOpts): Promise<AudioBuffer> {
  const r = await renderMulti(p, o, null);
  return r.mix;
}

/** Rango [start, end) en ticks y modo efectivo para unas opciones de render. */
export function renderRange(p: Project, o: RenderOpts) {
  let start = 0, end: number;
  const mode: 'pattern' | 'song' = o.mode === 'pattern' ? 'pattern' : 'song';
  if (mode === 'pattern') {
    const pat = p.patterns.find((x) => x.id === (o.patternId ?? p.currentPattern))!;
    end = patternLength(p, pat);
  } else if (o.range && o.range.end > o.range.start) { start = o.range.start; end = o.range.end; }
  else if (o.loopRange && p.loop.enabled) { start = p.loop.start; end = p.loop.end; }
  else end = songLength(p);
  return { start, end, mode };
}

/**
 * Render offline. Si `stems` contiene ids de pistas del mixer, además de la mezcla se
 * capturan las salidas post-fader de esas pistas (con sus efectos y respetando el enrutamiento),
 * todas en el mismo render: misma duración y sincronía exacta. -1 = Master.
 */
export async function renderMulti(p: Project, o: RenderOpts, stems: number[] | null): Promise<{ mix: AudioBuffer; stems: Map<number, AudioBuffer> }> {
  await prepareStretches(p); // los clips con time-stretch necesitan su buffer procesado
  if (ENGINE_MODE.on) { await ensureNativeInstruments(p); return renderMultiNative(p, o, stems); }
  await ensureProjectInstruments(p.channels, new OfflineAudioContext(1, 1, o.sampleRate)); // instrumentos multisample
  // plugins nativos: instancias propias para el render + latencia que hay que recortar al final
  const nat = usesNative(p) ? await offlineResolver(p, o.sampleRate) : null;
  try {
  const { start, end, mode } = renderRange(p, o);
  const tl = timeline(p, mode);
  const dur = tl.sec(end) - tl.sec(start) + o.tailSec;
  const outs = stems ? stems.length : 0;
  const channels = 2 + outs * 2;
  // pre-roll: los instrumentos nativos necesitan recibir sus notas con la latencia del puente de antelación
  const preroll = nat && p.channels.some((c) => c.kind === 'plugin' && c.pluginRef) ? nat.resolver.B * nat.resolver.D : 0;
  const pdc = (nat ? nativeMixLatency(p, nat.resolver) : 0) + preroll;
  const frames = Math.max(1, Math.ceil(dur * o.sampleRate));
  const ctx = new OfflineAudioContext(channels, frames + pdc, o.sampleRate);
  const merger = ctx.createChannelMerger(channels);
  merger.connect(ctx.destination);
  const mixBus = ctx.createGain();
  const graph = new AudioGraph(ctx, false, mixBus);
  graph.native = nat?.resolver ?? null;
  graph.sync(p);
  if (nat) await graph.nativeReady();
  // mezcla -> canales 0/1
  const sp0 = ctx.createChannelSplitter(2); mixBus.connect(sp0); sp0.connect(merger, 0, 0); sp0.connect(merger, 1, 1);
  if (stems) {
    stems.forEach((id, i) => {
      const node: AudioNode | undefined = id === -1 ? graph.masterOut : graph.stemTap(id); // post-fader y alineada con la mezcla (PDC)
      if (!node) return;
      const sp = ctx.createChannelSplitter(2); node.connect(sp);
      sp.connect(merger, 0, 2 + i * 2); sp.connect(merger, 1, 3 + i * 2);
    });
  }
  if (mode === 'song') graph.automated = automationTargetsInSong(p);
  let time = preroll / o.sampleRate;
  for (let from = start; from < end; from += STEP_TICKS) {
    const to = Math.min(end, from + STEP_TICKS);
    if (mode === 'song') graph.setTempo(tl.bpm(from));
    fireChunk({ graph, p, mode, tl, from, to, time, includeOngoing: from === start, smoothAutomation: true });
    time += tl.sec(to) - tl.sec(from);
    if (o.onProgress && (from / STEP_TICKS) % 64 === 0) { o.onProgress(((from - start) / (end - start)) * 0.3); await new Promise((r) => setTimeout(r, 0)); }
  }
  o.onProgress?.(0.3);
  const total = (frames + pdc) / o.sampleRate;
  if (nat) {
    // render sincronizado con pulsar-host: cada S muestras se espera a tener todos los bloques procesados
    const R = nat.resolver, S = OFF_S;
    const bridges = graph.bridges();
    for (let k = 1; k * S < frames + pdc; k++) {
      const t = (k * S) / o.sampleRate;
      ctx.suspend(t).then(async () => {
        await Promise.all(bridges.map((b) => b.waitFor((k * S) / R.B)));
        o.onProgress?.(0.3 + 0.7 * (t / total));
        await ctx.resume();
      }).catch(() => {});
    }
  } else if (o.onProgress) {
    for (let t = 1; t < dur; t += 1) {
      ctx.suspend(t).then(() => { o.onProgress!(0.3 + 0.7 * (t / dur)); ctx.resume(); }).catch(() => {});
    }
  }
  const full = await ctx.startRendering();
  if (nat) {
    const under = await Promise.all(graph.bridges().map((b) => b.stats()));
    graph.bridges().forEach((b) => b.dispose());
    if (under.some((u) => u > 0)) throw new Error(`El host de plugins no respondió a tiempo (${under.reduce((a, u) => a + Math.max(0, u), 0)} bloques): vuelve a exportar.`);
  }
  // recortar la latencia de los plugins (la mezcla compensada empieza `pdc` muestras más tarde)
  let buf = full;
  if (pdc > 0) {
    buf = new AudioBuffer({ numberOfChannels: full.numberOfChannels, length: frames, sampleRate: full.sampleRate });
    for (let c = 0; c < full.numberOfChannels; c++) buf.copyToChannel(full.getChannelData(c).subarray(pdc, pdc + frames), c);
  }
  o.onProgress?.(1);
  const pick = (c0: number) => {
    const b = new AudioBuffer({ numberOfChannels: 2, length: buf.length, sampleRate: buf.sampleRate });
    b.copyToChannel(buf.getChannelData(c0), 0); b.copyToChannel(buf.getChannelData(c0 + 1), 1);
    return b;
  };
  const res = new Map<number, AudioBuffer>();
  stems?.forEach((id, i) => res.set(id, pick(2 + i * 2)));
  return { mix: outs ? pick(0) : buf, stems: res };
  } finally { nat?.cleanup(); }
}

/**
 * Render con el motor nativo (escritorio): los mismos eventos que la reproducción (playback.ts), procesados por
 * pulsar-host más rápido que tiempo real. Los plugins se procesan dentro del motor (sin puente).
 */
async function renderMultiNative(p: Project, o: RenderOpts, stems: number[] | null): Promise<{ mix: AudioBuffer; stems: Map<number, AudioBuffer> }> {
  const nat = usesNative(p) ? await offlineResolver(p, o.sampleRate) : null;
  try {
    const { start, end, mode } = renderRange(p, o);
    const tl = timeline(p, mode);
    const dur = tl.sec(end) - tl.sec(start) + o.tailSec;
    const frames = Math.max(1, Math.ceil(dur * o.sampleRate));
    const g = new NativeGraph('offline', (ref) => nat?.instIds.get(ref));
    g.sync(p);
    if (mode === 'song') g.automated = automationTargetsInSong(p);
    let time = 0;
    for (let from = start; from < end; from += STEP_TICKS) {
      const to = Math.min(end, from + STEP_TICKS);
      if (mode === 'song') g.setTempo(tl.bpm(from));
      fireChunk({ graph: g, p, mode, tl, from, to, time, includeOngoing: from === start, smoothAutomation: true });
      time += tl.sec(to) - tl.sec(from);
    }
    o.onProgress?.(0.1);
    // PDC: sólo la latencia propia de los plugins (no hay puente)
    const zr = { B: 0, D: 0, instFor: async () => null, latencyOf: (ref: string) => nat?.resolver.latencyOf(ref) ?? 0 };
    const lat = stripLatencies(p, zr);
    const L = lat.get(0) ?? 0;
    const stemIds = (stems ?? []).filter((id) => id !== -1);
    const out = await renderNative(g.model(p), g.takeEvents(), frames + L, o.sampleRate, stemIds, nat ? [...nat.instIds.values()] : [], (f) => o.onProgress?.(0.1 + 0.9 * f));
    const mk = (l: Float32Array<ArrayBuffer>, r: Float32Array<ArrayBuffer>, shift: number) => {
      const b = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: o.sampleRate });
      b.copyToChannel(l.subarray(shift, shift + frames), 0); b.copyToChannel(r.subarray(shift, shift + frames), 1);
      return b;
    };
    const mix = mk(out[0], out[1], L);
    const res = new Map<number, AudioBuffer>();
    stems?.forEach((id) => {
      if (id === -1) { res.set(-1, mix); return; }
      const k = stemIds.indexOf(id);
      // la salida de una pista va (L - su latencia) por delante de la mezcla final
      res.set(id, mk(out[2 + k * 2], out[3 + k * 2], lat.get(id) ?? 0));
    });
    o.onProgress?.(1);
    return { mix, stems: res };
  } finally { nat?.cleanup(); }
}

export function encodeWav(buf: AudioBuffer, bitDepth: 16 | 24 | 32): Blob {
  const ch = buf.numberOfChannels, sr = buf.sampleRate, n = buf.length;
  const bps = bitDepth / 8;
  const dataLen = n * ch * bps;
  const ab = new ArrayBuffer(44 + dataLen);
  const v = new DataView(ab);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, bitDepth === 32 ? 3 : 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * bps, true); v.setUint16(32, ch * bps, true); v.setUint16(34, bitDepth, true);
  w(36, 'data'); v.setUint32(40, dataLen, true);
  const chans = Array.from({ length: ch }, (_, i) => buf.getChannelData(i));
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      if (bitDepth === 16) { v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
      else if (bitDepth === 24) { const x = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff); v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255); o += 3; }
      else { v.setFloat32(o, chans[c][i], true); o += 4; }
    }
  }
  return new Blob([ab], { type: 'audio/wav' });
}

export function peakOf(buf: AudioBuffer) {
  let m = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i])); }
  return m;
}

export function normalizeBuffer(buf: AudioBuffer, target = 0.98) {
  const pk = peakOf(buf); if (pk <= 0) return;
  const k = target / pk;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
}
