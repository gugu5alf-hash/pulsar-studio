// Mapa de tempo y mapa de compases.
// Toda conversión ticks <-> segundos pasa por aquí: reproducción en vivo, exportación offline,
// grabación, metrónomo, regla y clips de audio usan exactamente las mismas reglas.
//
// Tempo: el tempo inicial es project.bpm; project.tempo contiene puntos posteriores.
//   Un punto con ramp=false cambia el tempo instantáneamente en su tick.
//   Un punto con ramp=true hace una transición lineal (en BPM, a lo largo de los ticks) desde el punto anterior.
// Integral exacta de una rampa lineal bpm(x) = b0 + k·x:  t(x) = 60/(PPQ·k) · ln((b0 + k·x) / b0)
import { PPQ, STEP_TICKS, type Project, type TempoPoint } from '../state/types';

interface Seg { tick: number; sec: number; b0: number; b1: number; len: number } // len = Infinity en el último

const cache = new WeakMap<object, { bpm: number; segs: Seg[] }>();

function segments(p: Pick<Project, 'bpm' | 'tempo'>): Seg[] {
  const key = (p.tempo ?? []) as object;
  const c = cache.get(key);
  if (c && c.bpm === p.bpm) return c.segs;
  const pts: TempoPoint[] = [...(p.tempo ?? [])].filter((x) => x.tick > 0).sort((a, b) => a.tick - b.tick);
  const segs: Seg[] = [];
  let tick = 0, bpm = p.bpm, sec = 0;
  for (const pt of pts) {
    const len = pt.tick - tick;
    if (len <= 0) { bpm = pt.bpm; continue; }
    const b1 = pt.ramp ? pt.bpm : bpm;
    const s: Seg = { tick, sec, b0: bpm, b1, len };
    segs.push(s);
    sec += segSeconds(s, len);
    tick = pt.tick; bpm = pt.bpm;
  }
  segs.push({ tick, sec, b0: bpm, b1: bpm, len: Infinity });
  cache.set(key, { bpm: p.bpm, segs });
  return segs;
}

function segSeconds(s: Seg, x: number): number {
  if (x <= 0) return 0;
  if (s.b0 === s.b1 || !isFinite(s.len)) return (x * 60) / (PPQ * s.b0);
  const k = (s.b1 - s.b0) / s.len;
  return (60 / (PPQ * k)) * Math.log((s.b0 + k * x) / s.b0);
}
function segTicks(s: Seg, t: number): number {
  if (t <= 0) return 0;
  if (s.b0 === s.b1 || !isFinite(s.len)) return (t * PPQ * s.b0) / 60;
  const k = (s.b1 - s.b0) / s.len;
  return (s.b0 * (Math.exp((t * PPQ * k) / 60) - 1)) / k;
}

function segAtTick(segs: Seg[], tick: number): Seg {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].tick <= tick) lo = m; else hi = m - 1; }
  return segs[lo];
}
function segAtSec(segs: Seg[], sec: number): Seg {
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].sec <= sec) lo = m; else hi = m - 1; }
  return segs[lo];
}

/** Segundos absolutos desde el tick 0. */
export function ticksToSeconds(p: Pick<Project, 'bpm' | 'tempo'>, tick: number): number {
  if (tick <= 0) return (tick * 60) / (PPQ * p.bpm);
  const s = segAtTick(segments(p), tick);
  return s.sec + segSeconds(s, tick - s.tick);
}
/** Tick absoluto en el segundo `sec`. */
export function secondsToTick(p: Pick<Project, 'bpm' | 'tempo'>, sec: number): number {
  if (sec <= 0) return (sec * PPQ * p.bpm) / 60;
  const s = segAtSec(segments(p), sec);
  return s.tick + segTicks(s, sec - s.sec);
}
/** Tick que se alcanza tras `sec` segundos desde `fromTick`. */
export function tickAfterSeconds(p: Pick<Project, 'bpm' | 'tempo'>, fromTick: number, sec: number) {
  return secondsToTick(p, ticksToSeconds(p, fromTick) + sec);
}
/** Duración en segundos entre dos ticks. */
export function secondsBetween(p: Pick<Project, 'bpm' | 'tempo'>, a: number, b: number) {
  return ticksToSeconds(p, b) - ticksToSeconds(p, a);
}
/** Tempo instantáneo en un tick. */
export function bpmAt(p: Pick<Project, 'bpm' | 'tempo'>, tick: number): number {
  const s = segAtTick(segments(p), Math.max(0, tick));
  if (!isFinite(s.len) || s.b0 === s.b1) return s.b0;
  return s.b0 + ((s.b1 - s.b0) * (tick - s.tick)) / s.len;
}

/** Línea de tiempo según el modo: en modo patrón el tempo es constante (tempo inicial). */
export interface Timeline { sec(tick: number): number; bpm(tick: number): number }
export function timeline(p: Project, mode: 'pattern' | 'song'): Timeline {
  if (mode === 'pattern' || !p.tempo?.length) {
    const k = 60 / (PPQ * p.bpm);
    return { sec: (t) => t * k, bpm: () => p.bpm };
  }
  return { sec: (t) => ticksToSeconds(p, t), bpm: (t) => bpmAt(p, t) };
}

// ---------------------------------------------------------------- compases
export interface MeterSeg { bar: number; tick: number; num: number; den: number; barLen: number; beatLen: number }

const mcache = new WeakMap<object, { sig: string; segs: MeterSeg[] }>();
export function meterSegments(p: Pick<Project, 'timeSig' | 'sigs'>): MeterSeg[] {
  const key = (p.sigs ?? []) as object;
  const sig = p.timeSig.join('/');
  const c = mcache.get(key);
  if (c && c.sig === sig) return c.segs;
  const mk = (bar: number, tick: number, num: number, den: number): MeterSeg => ({ bar, tick, num, den, beatLen: (PPQ * 4) / den, barLen: ((PPQ * 4) / den) * num });
  const segs: MeterSeg[] = [mk(0, 0, p.timeSig[0], p.timeSig[1])];
  for (const s of [...(p.sigs ?? [])].filter((x) => x.bar > 0).sort((a, b) => a.bar - b.bar)) {
    const last = segs[segs.length - 1];
    if (s.bar <= last.bar) { segs[segs.length - 1] = mk(last.bar, last.tick, s.num, s.den); continue; }
    const tick = last.tick + (s.bar - last.bar) * last.barLen;
    segs.push(mk(s.bar, tick, s.num, s.den));
  }
  mcache.set(key, { sig, segs });
  return segs;
}
function meterAtTick(segs: MeterSeg[], tick: number) { let r = segs[0]; for (const s of segs) if (s.tick <= tick) r = s; else break; return r; }
function meterAtBar(segs: MeterSeg[], bar: number) { let r = segs[0]; for (const s of segs) if (s.bar <= bar) r = s; else break; return r; }

export function barStartTick(p: Pick<Project, 'timeSig' | 'sigs'>, bar: number): number {
  const m = meterAtBar(meterSegments(p), bar);
  return m.tick + (bar - m.bar) * m.barLen;
}
/** Posición musical: compás (0-), tiempo (0-), step (0-), y tick dentro del step. */
export function tickToBBS(p: Pick<Project, 'timeSig' | 'sigs'>, tick: number) {
  const m = meterAtTick(meterSegments(p), Math.max(0, tick));
  const rel = Math.max(0, tick) - m.tick;
  const bar = m.bar + Math.floor(rel / m.barLen);
  const inBar = rel - Math.floor(rel / m.barLen) * m.barLen;
  return { bar, beat: Math.floor(inBar / m.beatLen), step: Math.floor((inBar % m.beatLen) / STEP_TICKS), num: m.num, den: m.den };
}
export function barLenAt(p: Pick<Project, 'timeSig' | 'sigs'>, tick: number) { return meterAtTick(meterSegments(p), tick).barLen; }
export function beatLenAt(p: Pick<Project, 'timeSig' | 'sigs'>, tick: number) { return meterAtTick(meterSegments(p), tick).beatLen; }

/** Ajusta un tick al compás (o tiempo) más cercano / anterior respetando los cambios de compás. */
export function snapToMeter(p: Pick<Project, 'timeSig' | 'sigs'>, tick: number, unit: 'bar' | 'beat', round: boolean): number {
  const m = meterAtTick(meterSegments(p), Math.max(0, tick));
  const L = unit === 'bar' ? m.barLen : m.beatLen;
  const rel = tick - m.tick;
  const n = round ? Math.round(rel / L) : Math.floor(rel / L);
  return Math.max(0, m.tick + n * L);
}

/** Lista de compases y tiempos (ticks) en [0, end) para dibujar rejillas y la regla. */
export function gridLines(p: Pick<Project, 'timeSig' | 'sigs'>, end: number): { bars: { tick: number; bar: number; sig?: string }[]; beats: number[] } {
  const bars: { tick: number; bar: number; sig?: string }[] = [];
  const beats: number[] = [];
  const segs = meterSegments(p);
  let bar = 0;
  for (;;) {
    const t = barStartTick(p, bar);
    if (t >= end) break;
    const m = meterAtBar(segs, bar);
    bars.push({ tick: t, bar, sig: m.bar === bar && bar > 0 ? `${m.num}/${m.den}` : undefined });
    for (let b = 1; b < m.num; b++) beats.push(t + b * m.beatLen);
    bar++;
    if (bar > 5000) break;
  }
  return { bars, beats };
}
