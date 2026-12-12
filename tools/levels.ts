// Nivelado de la biblioteca de instrumentos (se aplica al construirla en buildlib.ts, y con tools/relevel.ts a una
// biblioteca ya construida). Solo cambia instrument.json: las muestras no se vuelven a codificar.
//  1. Silencio inicial: cada zona empieza en el primer frame audible de su muestra (menos 1,5 ms), así la nota suena
//     en cuanto se pulsa la tecla. Algunas muestras originales traían de 10 a 400 ms de silencio delante.
//  2. Volumen por sonoridad: antes se normalizaba por el pico de la capa más fuerte, y eso dejaba instrumentos hasta
//     20 dB más bajos que otros (un pico aislado en una tecla limitaba todo el instrumento). Ahora se mide la
//     sonoridad (ponderación K de ITU-R BS.1770) de notas C3, G3, C4, G4 y C5 a velocity 100, como suenan en Pulsar
//     (zonas, ganancias, curva de velocity, envolvente, filtro, paneo), y se lleva cada instrumento a TARGET_LUFS.
//     Ninguna zona puede superar PEAK_MAX de pico: si una lo supera solo se baja esa zona.
import { readFile, writeFile } from 'fs/promises';
import { execFileSync, spawnSync } from 'child_process';
import path from 'path';
import type { InstrumentDef, InstZone } from '../src/instruments/types';

export const TARGET_LUFS = -20;
const PEAK_MAX = 0.89;      // -1 dBFS por nota
const MAX_BOOST_DB = 18, MAX_CUT_DB = 12;
const PREROLL_SEC = 0.0015; // margen antes del primer frame audible
const SR = 48000;

interface Decoded { sr: number; mono: boolean; full: Float32Array[] }
function decode(file: string, sr = 0): Float32Array[] { // siempre 2 canales (mono: -3 dB por lado)
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '2', ...(sr ? ['-ar', String(sr)] : []), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  const b = r.stdout; const x = new Float32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
  const n = x.length >> 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = x[2 * i]; R[i] = x[2 * i + 1]; }
  return [L, R];
}
function fileInfo(file: string) {
  const st = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'json', file]).toString()).streams[0];
  return { sr: +st.sample_rate, mono: +st.channels === 1 };
}

function biquad(x: Float32Array, b0: number, b1: number, b2: number, a1: number, a2: number) {
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
// ponderación K (BS.1770) a 48 kHz
const kWeight = (x: Float32Array) => biquad(biquad(x, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), 1, -2, 1, -1.99004745483398, 0.99007225036621);
/** Paso bajo (como BiquadFilterNode, Q en dB) con corte variable: fcAt(t) en Hz, coeficientes cada 32 frames. */
function lowpass(x: Float32Array, fcAt: (t: number) => number, qdb: number) {
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  const Q = Math.pow(10, qdb / 20) || 0.707;
  for (let i = 0; i < x.length; i++) {
    if ((i & 31) === 0) {
      const w = (2 * Math.PI * Math.max(10, Math.min(fcAt(i / SR), SR * 0.45))) / SR, al = Math.sin(w) / (2 * Q), c = Math.cos(w), a0 = 1 + al;
      b0 = (1 - c) / 2 / a0; b1 = (1 - c) / a0; b2 = b0; a1 = (-2 * c) / a0; a2 = (1 - al) / a0;
    }
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
const zonesFor = (def: InstrumentDef, key: number, vel127: number) =>
  def.zones.filter((z) => key >= z.lokey && key <= z.hikey && vel127 >= z.lovel && vel127 <= z.hivel && (!z.seqLength || (z.seqPosition ?? 1) === 1));

/** Nota renderizada como la tocan los motores (aproximación sin round robin ni envolvente de filtro). */
function renderNote(get: (f: string) => Decoded, def: InstrumentDef, key: number, vel: number, dur = 1) {
  const n = Math.round(dur * SR); const out = [new Float32Array(n), new Float32Array(n)];
  const zs = zonesFor(def, key, Math.round(vel * 127)); if (!zs.length) return null;
  const v2g = def.vel2gain ?? 1;
  for (const z of zs) {
    // se lee la muestra a su frecuencia original (frames del archivo), como los motores
    const d = get(z.sample), s = d.full;
    const rate = (Math.pow(2, ((key - z.root) * (z.keyTrack ?? 100)) / 1200 + (z.tune ?? 0) / 1200) * d.sr) / SR;
    const g = (z.gain ?? 1) * (1 - v2g + v2g * vel * vel);
    const a = Math.max(0.001, z.a ?? 0.002), h = z.h ?? 0, dc = Math.max(0.001, z.d ?? 0), sus = z.s ?? 1;
    const loop = z.loopEnd !== undefined && z.loopStart !== undefined && z.loopEnd > z.loopStart;
    const ls = z.loopStart ?? 0, le = z.loopEnd ?? 0;
    let ch = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) {
      let p = i * rate + (z.offset ?? 0);
      if (loop && p >= le) p = ls + ((p - ls) % (le - ls));
      const i0 = Math.floor(p); if (i0 + 1 >= s[0].length) break;
      const f = p - i0, t = i / SR;
      const e = t < a ? t / a : t < a + h ? 1 : sus + (1 - sus) * Math.exp(-(t - a - h) / (dc / 3));
      for (let c = 0; c < 2; c++) ch[c][i] = (s[c][i0] * (1 - f) + s[c][i0 + 1] * f) * g * e;
    }
    if (z.cutoff) {
      const fc = z.cutoff * Math.pow(2, ((z.cutVel ?? 0) * (vel - 1) + (z.cutKey ?? 0) * key) / 1200);
      // envolvente del filtro en cents (mismas etapas que graph.ts / Engine.h)
      const depth = (z.fegDepth ?? 0) + (z.fegVel ?? 0) * vel;
      const fd = Math.max(0, z.fegDelay ?? 0), fa = Math.max(0.001, z.fegA ?? 0), fh = z.fegH ?? 0, fdd = Math.max(0.001, z.fegD ?? 0), fs = z.fegS ?? 1;
      const env = (t: number) => !depth || t < fd ? 0 : t < fd + fa ? (depth * (t - fd)) / fa : t < fd + fa + fh ? depth : depth * fs + depth * (1 - fs) * Math.exp(-(t - fd - fa - fh) / (fdd / 3));
      ch = ch.map((x) => lowpass(x, (t) => fc * Math.pow(2, env(t) / 1200), z.reso ?? 0));
    }
    // canal mono: ffmpeg lo reparte a -3 dB por lado, igual que el panorama del canal (StereoPannerNode) con una voz
    // mono sin paneo; una zona con paneo propio pasa a estéreo a nivel completo (1, 1) antes de aplicar su ley
    if (z.pan) {
      const up = d.mono ? Math.SQRT2 : 1;
      const x = (Math.max(-1, Math.min(1, z.pan)) + 1) / 2, gl = Math.cos((x * Math.PI) / 2) * Math.SQRT2 * up, gr = Math.sin((x * Math.PI) / 2) * Math.SQRT2 * up;
      ch[0] = ch[0].map((v) => v * gl); ch[1] = ch[1].map((v) => v * gr);
    }
    for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) out[c][i] += ch[c][i];
  }
  return out;
}
function energy(o: Float32Array[]) { let e = 0; for (const c of o) { const k = kWeight(c); let s = 0; for (const v of k) s += v * v; e += s / k.length; } return e; }
const lufs = (e: number) => -0.691 + 10 * Math.log10(e || 1e-12);

/** Sonoridad media (LUFS aproximados) de C3, G3, C4, G4, C5 a velocity 100. */
export function measureLoudness(def: InstrumentDef, get: (f: string) => Decoded) {
  let e = 0, n = 0;
  for (const key of [48, 55, 60, 67, 72]) { const o = renderNote(get, def, key, 100 / 127); if (o) { e += energy(o); n++; } }
  return n ? lufs(e / n) : NaN;
}

export async function levelInstrument(dir: string, def: InstrumentDef, log = (s: string) => console.log(s)) {
  const cache = new Map<string, Decoded>();
  const get = (f: string) => {
    let d = cache.get(f);
    if (!d) { const file = path.join(dir, f); d = { ...fileInfo(file), full: decode(file) }; cache.set(f, d); }
    return d;
  };
  // 1. silencio inicial
  let trimmed = 0, maxTrim = 0;
  for (const z of def.zones) {
    const d = get(z.sample), x = d.full;
    const start = Math.max(0, Math.round(z.offset ?? 0));
    let pk = 0; for (const c of x) for (let i = start; i < c.length; i++) pk = Math.max(pk, Math.abs(c[i]));
    const thr = Math.max(0.00006, pk * 0.01); // 1 % del pico de la muestra (las capas muy suaves también)
    let i = start; while (i < x[0].length && Math.abs(x[0][i]) < thr && Math.abs(x[1][i]) < thr) i++;
    let off = Math.max(start, i - Math.round(PREROLL_SEC * d.sr));
    if (z.loopStart !== undefined && z.loopEnd !== undefined && z.loopEnd > z.loopStart) off = Math.min(off, Math.max(start, z.loopStart - 64));
    if (off - start > d.sr * 0.002) { z.offset = off; trimmed++; maxTrim = Math.max(maxTrim, (off - start) / d.sr); }
  }
  // 2. volumen por sonoridad
  const before = measureLoudness(def, get);
  let gainDb = Number.isFinite(before) ? Math.max(-MAX_CUT_DB, Math.min(MAX_BOOST_DB, TARGET_LUFS - before)) : 0;
  const mul = Math.pow(10, gainDb / 20);
  let limited = 0;
  const peakOf = (z: InstZone) => { const x = get(z.sample).full; let p = 0; for (const c of x) for (let i = Math.round(z.offset ?? 0); i < c.length; i++) p = Math.max(p, Math.abs(c[i])); return p; };
  for (const z of def.zones) {
    let g = (z.gain ?? 1) * mul;
    const p = peakOf(z) * g;
    if (p > PEAK_MAX) { g *= PEAK_MAX / p; limited++; }
    z.gain = +g.toFixed(5);
  }
  const after = measureLoudness(def, get);
  log(`${def.id}: ${before.toFixed(1)} → ${after.toFixed(1)} LUFS (${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB${limited ? `, ${limited} zonas limitadas a -1 dBFS` : ''})${trimmed ? `; silencio inicial recortado en ${trimmed} zonas (máx. ${(maxTrim * 1000).toFixed(0)} ms)` : ''}`);
  return { before, after, gainDb, limited, trimmed };
}

/** Nivela todos los instrumentos de una biblioteca construida (carpeta con index.json). */
export async function levelLibrary(lib: string, only?: string[]) {
  const idx = JSON.parse(await readFile(path.join(lib, 'index.json'), 'utf8'));
  for (const e of idx.instruments) {
    if (only && !only.includes(e.id)) continue;
    const file = path.join(lib, e.path);
    const def = JSON.parse(await readFile(file, 'utf8')) as InstrumentDef;
    await levelInstrument(path.dirname(file), def);
    await writeFile(file, JSON.stringify(def));
  }
}
