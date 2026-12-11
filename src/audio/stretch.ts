// Time-stretch de clips de audio.
//  · resample: cambia la velocidad de lectura (duración y tono cambian juntos, como una cinta).
//  · stretch:  phase vocoder (vocoder.ts) en un Worker: duración y tono independientes.
// Los buffers estirados se guardan en caché por (sample, ratio, tono) y se registran como
// samples derivados; el proyecto sólo guarda los parámetros, y se recalculan al abrirlo.
import type { Clip, ClipStretch, Project } from '../state/types';
import { bpmAt } from './tempo';
import { getSample, registerDerived, getDerived } from './samples';
import { stretchChannel } from './vocoder';
import StretchWorker from './stretch.worker?worker&inline';

export const derivedKey = (sampleId: string, st: ClipStretch) => `${sampleId}~st~${st.ratio.toFixed(5)}~${st.pitch.toFixed(3)}`;
const isIdentity = (st: ClipStretch) => Math.abs(st.ratio - 1) < 1e-5 && Math.abs(st.pitch) < 1e-4;

/** Parámetros efectivos de un clip: con sampleBpm la relación sigue al tempo del proyecto. */
export function effectiveStretch(c: Pick<Clip, 'stretch' | 'start'>, p: Pick<Project, 'bpm' | 'tempo'>): ClipStretch | undefined {
  const st = c.stretch;
  if (!st) return undefined;
  if (st.sampleBpm && st.sampleBpm > 0) return { ...st, ratio: Math.round((st.sampleBpm / bpmAt(p, c.start)) * 1e5) / 1e5 };
  return st;
}

/** Buffer y velocidad de lectura que hay que usar para un clip. */
export function stretchedSource(sampleId: string, st?: ClipStretch): { id: string; rate: number; pending?: boolean } {
  if (!st) return { id: sampleId, rate: 1 };
  if (st.mode === 'resample') return { id: sampleId, rate: 1 / st.ratio };
  if (isIdentity(st)) return { id: sampleId, rate: 1 };
  const key = derivedKey(sampleId, st);
  if (getDerived(key)) return { id: key, rate: 1 };
  void ensureStretch(sampleId, st);
  // mientras se calcula (normalmente < 1 s) se reproduce con la duración correcta por remuestreo
  return { id: sampleId, rate: 1 / st.ratio, pending: true };
}

let worker: Worker | null = null;
let workerFailed = false;
let seq = 0;
const waiting = new Map<number, { ok: (c: Float32Array[]) => void; ko: (e: Error) => void }>();
function getWorker(): Worker | null {
  if (worker || workerFailed) return worker;
  try {
    const w = new StretchWorker();
    worker = w;
    w.onmessage = (e) => {
      const w = waiting.get(e.data.id); if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.error) w.ko(new Error(e.data.error)); else w.ok(e.data.chans);
    };
    w.onerror = () => { workerFailed = true; worker = null; for (const w of waiting.values()) w.ko(new Error('worker')); waiting.clear(); };
  } catch { workerFailed = true; worker = null; }
  return worker;
}

async function process(chans: Float32Array[], ratio: number, pitch: number, sr: number): Promise<Float32Array[]> {
  const w = getWorker();
  if (w) {
    try {
      return await new Promise<Float32Array[]>((ok, ko) => { const id = ++seq; waiting.set(id, { ok, ko }); w.postMessage({ id, chans, ratio, pitch, sr }); });
    } catch { /* cae al hilo principal */ }
  }
  return chans.map((c) => stretchChannel(c, ratio, pitch, sr));
}

const pending = new Map<string, Promise<AudioBuffer | null>>();
const listeners = new Set<() => void>();
export const onStretchReady = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const stretchBusy = () => pending.size > 0;

/** Calcula (o devuelve de la caché) el buffer estirado. */
export function ensureStretch(sampleId: string, st: ClipStretch): Promise<AudioBuffer | null> {
  const key = derivedKey(sampleId, st);
  const have = getDerived(key);
  if (have) return Promise.resolve(have);
  const run = pending.get(key);
  if (run) return run;
  const smp = getSample(sampleId);
  if (!smp) return Promise.resolve(null);
  const b = smp.buffer;
  const chans: Float32Array[] = [];
  for (let c = 0; c < b.numberOfChannels; c++) chans.push(b.getChannelData(c).slice());
  const pr = process(chans, st.ratio, st.pitch, b.sampleRate).then((out) => {
    const buf = new AudioBuffer({ numberOfChannels: out.length, length: out[0].length, sampleRate: b.sampleRate });
    out.forEach((c, i) => buf.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    registerDerived(key, buf);
    pending.delete(key);
    listeners.forEach((f) => f());
    return buf;
  }).catch(() => { pending.delete(key); return null; });
  pending.set(key, pr);
  return pr;
}

/** Asegura que todos los clips en modo stretch tienen su buffer listo (antes de exportar). */
export async function prepareStretches(p: Project): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  for (const c of p.clips) {
    const st = c.kind === 'audio' && c.sampleId ? effectiveStretch(c, p) : undefined;
    if (st && st.mode === 'stretch' && !isIdentity(st)) jobs.push(ensureStretch(c.sampleId!, st));
  }
  await Promise.all(jobs);
}

/** Relación de estiramiento para que un sample de `sampleBpm` siga el tempo `bpm`. */
export const ratioForTempo = (sampleBpm: number, bpm: number) => sampleBpm / bpm;

/** Estimación del tempo original suponiendo que el sample dura un número entero de compases (1-16) de 4 tiempos. */
export function guessSampleBpm(durSec: number, near: number): number {
  let best = near, err = Infinity;
  for (const bars of [1, 2, 4, 8, 16]) for (const beats of [bars * 4, bars * 2]) {
    const b = (beats * 60) / durSec;
    if (b < 60 || b > 200) continue;
    const e = Math.abs(Math.log(b / near));
    if (e < err) { err = e; best = b; }
  }
  return Math.round(best * 100) / 100;
}
