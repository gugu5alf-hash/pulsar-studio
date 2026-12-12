// Construye la biblioteca de instrumentos de Pulsar Studio a partir de bibliotecas libres (CC0 / CC-BY / dominio
// público / licencia GeneralUser GS). Selecciona capas de velocity y muestras, recorta las colas largas con un
// fundido, convierte a FLAC 16 bits y escribe instruments/<id>/instrument.json + index.json + licencias.
// Uso: node buildlib.mjs <carpeta-fuentes> <carpeta-salida>
import { readFile, writeFile, mkdir, stat } from 'fs/promises';
import { execFileSync, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import path from 'path';
import { parseSfz } from '../src/instruments/sfz';
import { parseSf2, type Sf2File } from '../src/instruments/sf2';
import type { InstrumentDef, InstZone, LibraryEntry } from '../src/instruments/types';
import { parseKey } from '../src/instruments/types';
import { levelInstrument } from './levels';

const SRC = path.resolve(process.argv[2] ?? '/home/user/libsrc');
const OUT = path.resolve(process.argv[3] ?? '/home/user/pulsar-lib');
const ONLY = process.argv[4]?.split(',');

interface Lic { license: string; author: string; source: string; text: string }
const LIC: Record<string, Lic> = {
  pd: { license: 'Public Domain', author: 'AKAI (muestras), mapeo SFZ por kinwie', source: 'https://github.com/sfzinstruments/SplendidGrandPiano', text: 'Muestras publicadas como dominio público por AKAI. Mapeo SFZ de sfzinstruments (kinwie).' },
  vsco: { license: 'CC0-1.0', author: 'Versilian Studios (VSCO 2 Community Edition)', source: 'https://github.com/sgossner/VSCO-2-CE', text: 'Versilian Studios Chamber Orchestra 2: Community Edition — Creative Commons CC0 1.0 (dominio público).' },
  vcsl: { license: 'CC0-1.0', author: 'Versilian Studios (VCSL)', source: 'https://github.com/sgossner/VCSL', text: 'Versilian Community Sample Library — Creative Commons CC0 1.0 (dominio público).' },
  greg: { license: 'CC-BY-3.0', author: 'Greg Sullivan (muestras), mapeo SFZ por kinwie', source: 'https://github.com/sfzinstruments/GregSullivan.E-Pianos', text: 'Muestras de Greg Sullivan, Creative Commons Atribución 3.0 (https://creativecommons.org/licenses/by/3.0/). Atribución obligatoria: "Greg Sullivan E-Pianos". Se han recortado y convertido a FLAC.' },
  karo: { license: 'CC0-1.0', author: 'Karoryfer Lecolds', source: 'https://github.com/sfzinstruments (Karoryfer)', text: 'Karoryfer Lecolds — Creative Commons CC0 1.0 (dominio público).' },
  gu: { license: 'GeneralUser-GS-2.0', author: 'S. Christian Collins (GeneralUser GS 2.0.3)', source: 'https://github.com/mrbumpy409/GeneralUser-GS', text: 'GeneralUser GS v2.0 — uso sin restricciones para crear música, privada o comercial; se permite usarlo en proyectos de software y modificarlo. El autor advierte que no puede garantizar al 100 % el origen de todas las muestras (ver documentation/LICENSE.txt del original).' },
  pulsar: { license: 'CC0-1.0', author: 'Pulsar Studio', source: 'generado por tools/buildlib.ts (sinte sustractivo renderizado a muestras)', text: 'Muestras generadas por Pulsar Studio; dominio público (CC0).' },
};

// ------------------------------------------------------------------ audio
function probe(file: string) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels:stream=duration_ts,duration', '-of', 'json', file]).toString();
  const s = JSON.parse(out).streams[0];
  return { sr: +s.sample_rate, ch: +s.channels, dur: +s.duration };
}
function decodeMono(file: string, startSec = 0, durSec = 1.5, sr = 0): Float32Array {
  const args = ['-v', 'error', '-ss', String(startSec), '-t', String(durSec), '-i', file, '-ac', '1', ...(sr ? ['-ar', String(sr)] : []), '-f', 'f32le', '-'];
  const r = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  const b = r.stdout; return new Float32Array(b.buffer, b.byteOffset, b.byteLength >> 2).slice();
}
/** Altura (nota MIDI fraccionaria) por el método YIN; 0 si no hay periodicidad clara. */
function detectMidi(file: string): number | null {
  const sr = 44100; const x = decodeMono(file, 0.3, 0.3, sr);
  const W = 2048, maxT = Math.min(1200, x.length - W); if (maxT < 50) return null;
  const d = new Float64Array(maxT);
  for (let t = 1; t < maxT; t++) { let s = 0; for (let i = 0; i < W; i++) { const v = x[i] - x[i + t]; s += v * v; } d[t] = s; }
  let run = 0; const c = new Float64Array(maxT); c[0] = 1;
  for (let t = 1; t < maxT; t++) { run += d[t]; c[t] = (d[t] * t) / (run || 1); }
  for (let t = 20; t < maxT - 1; t++) if (c[t] < 0.15) { while (t + 1 < maxT && c[t + 1] < c[t]) t++; const a = c[t - 1], b = c[t], e = c[t + 1]; const sh = (a - e) / (2 * (a - 2 * b + e) || 1); return 69 + 12 * Math.log2(sr / (t + sh) / 440); }
  return null;
}
function peakOf(file: string) { const x = decodeMono(file, 0, 30); let p = 0; for (const v of x) p = Math.max(p, Math.abs(v)); return p; }

interface Job { src: string | Float32Array[]; srcSr?: number; offset: number; len: number; fade: number; out: string }
async function convert(j: Job) {
  try { await stat(j.out); return; } catch { /* hay que convertirlo */ }
  let input = typeof j.src === 'string' ? j.src : '';
  if (typeof j.src !== 'string') {
    // muestra extraída de un SF2: WAV flotante temporal
    input = j.out + '.tmp.wav';
    const ch = j.src.length, n = j.src[0].length, sr = j.srcSr!;
    const b = Buffer.alloc(44 + n * ch * 4);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n * ch * 4, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(ch, 22);
    b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * ch * 4, 28); b.writeUInt16LE(ch * 4, 32); b.writeUInt16LE(32, 34); b.write('data', 36); b.writeUInt32LE(n * ch * 4, 40);
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) b.writeFloatLE(j.src[c][i], 44 + (i * ch + c) * 4);
    await writeFile(input, b);
  }
  const { sr } = probe(input);
  const af: string[] = [];
  if (j.fade > 0) af.push(`afade=t=out:st=${Math.max(0, j.len / sr - j.fade).toFixed(4)}:d=${j.fade.toFixed(4)}`);
  const args = ['-v', 'error', '-y', '-i', input, '-af', [`atrim=start_sample=${j.offset}:end_sample=${j.offset + j.len}`, 'asetpts=N/SR/TB', ...af].join(','), '-sample_fmt', 's16', '-compression_level', '8', j.out];
  execFileSync('ffmpeg', args);
  if (typeof j.src !== 'string') spawnSync('rm', ['-f', input]);
}

// ------------------------------------------------------------------ selección de zonas
const velBands = (zs: InstZone[]) => [...new Set(zs.map((z) => `${z.lovel}-${z.hivel}`))].map((s) => s.split('-').map(Number) as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
/** Se queda con las capas de velocity indicadas (índices sobre las capas ordenadas) y las reparte en 1..127. */
function keepLayers(zs: InstZone[], idx: number[]): InstZone[] {
  const bands = velBands(zs).filter(([lo, hi]) => !(lo <= 1 && hi === 127) || velBands(zs).length === 1);
  const keep = idx.map((i) => bands[Math.min(bands.length - 1, i < 0 ? bands.length + i : i)]);
  const uniq = [...new Map(keep.map((b) => [b.join('-'), b])).values()];
  const n = uniq.length;
  const out: InstZone[] = [];
  uniq.forEach((b, i) => {
    const lo = i === 0 ? 1 : Math.round((i * 127) / n) + 1, hi = i === n - 1 ? 127 : Math.round(((i + 1) * 127) / n);
    for (const z of zs) if (z.lovel === b[0] && z.hivel === b[1]) out.push({ ...z, lovel: lo, hivel: hi });
  });
  return out;
}
/** Dentro de cada capa deja como máximo una muestra cada `step` semitonos y reparte las teclas entre ellas. */
function thin(zs: InstZone[], step: number): InstZone[] {
  const byLayer = new Map<string, InstZone[]>();
  for (const z of zs) { const k = `${z.lovel}-${z.hivel}-${z.seqPosition ?? 1}`; (byLayer.get(k) ?? byLayer.set(k, []).get(k)!).push(z); }
  const out: InstZone[] = [];
  for (const layer of byLayer.values()) {
    const sorted = [...layer].sort((a, b) => a.root - b.root);
    const lo = Math.min(...sorted.map((z) => z.lokey)), hi = Math.max(...sorted.map((z) => z.hikey));
    const kept: InstZone[] = [];
    for (const z of sorted) if (!kept.length || z.root - kept[kept.length - 1].root >= step) kept.push({ ...z });
    kept.forEach((z, i) => {
      z.lokey = i === 0 ? lo : Math.floor((kept[i - 1].root + z.root) / 2) + 1;
      z.hikey = i === kept.length - 1 ? hi : Math.floor((z.root + kept[i + 1].root) / 2);
    });
    out.push(...kept);
  }
  return out;
}
const firstRR = (zs: InstZone[]) => zs.filter((z) => !z.seqLength || z.seqPosition === 1).map((z) => ({ ...z, seqLength: undefined, seqPosition: undefined }));
const limitRR = (zs: InstZone[], n: number) => zs.filter((z) => !z.seqLength || z.seqPosition! <= n).map((z) => (z.seqLength ? { ...z, seqLength: Math.min(n, z.seqLength) } : z));

// ------------------------------------------------------------------ recetas
interface Recipe {
  id: string; name: string; category: string; lic: keyof typeof LIC; notes?: string;
  zones: () => Promise<{ zones: InstZone[]; sf2?: { file: Sf2File; samples: Map<string, any> }; base?: string }>;
  maxSec: (key: number) => number; // duración máxima de cada muestra
  vel2gain?: number; release?: number; attack?: number;
}
const sfzRead = async (p: string) => { try { return await readFile(path.join(SRC, p), 'latin1'); } catch { return null; } };
// Transposición de la tabla de teclas (p. ej. Karoryfer mapea el bajo una octava por encima de lo que suena)
const shift = (zs: InstZone[], n: number) => zs.map((z) => ({ ...z, lokey: Math.max(0, z.lokey + n), hikey: Math.max(0, z.hikey + n), root: z.root + n }));
const sfz = async (file: string, f: (z: InstZone[]) => InstZone[] = (z) => z) => { const r = await parseSfz(file, sfzRead); return { zones: f(r.def.zones), base: SRC }; };
let GU: Sf2File | null = null;
const gu = async (program: number, f: (z: InstZone[]) => InstZone[] = (z) => z) => {
  if (!GU) { const b = await readFile(path.join(SRC, 'GeneralUser-GS/GeneralUser-GS.sf2')); GU = parseSf2(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
  const p = GU.presets.find((x) => x.bank === 0 && x.program === program)!;
  const b = GU.build(p.index);
  return { zones: f(b.def.zones), sf2: { file: GU, samples: b.samples } };
};
// Sinte "pluck" generado aquí mismo (no hay fuente externa): dos dientes de sierra desafinados con PolyBLEP,
// filtro paso bajo de 2 polos con envolvente rápida y caída exponencial. Se renderiza una muestra cada 6 semitonos.
const pluckSynth = async () => {
  const sr = 48000, dur = 2.5, samples = new Map<string, any>(), zones: InstZone[] = [];
  const roots: number[] = []; for (let k = 30; k <= 102; k += 6) roots.push(k);
  for (const root of roots) {
    const f = 440 * Math.pow(2, (root - 69) / 12), n = Math.round(sr * dur), out = new Float32Array(n);
    const blep = (t: number, dt: number) => t < dt ? (t /= dt, t + t - t * t - 1) : t > 1 - dt ? (t = (t - 1) / dt, t * t + t + t + 1) : 0;
    let p1 = 0, p2 = 0.37, lp1 = 0, lp2 = 0, bp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, d1 = (f * 1.0035) / sr, d2 = (f * 0.9965) / sr;
      const s = (2 * p1 - 1 - blep(p1, d1)) + (2 * p2 - 1 - blep(p2, d2));
      p1 += d1; if (p1 >= 1) p1 -= 1; p2 += d2; if (p2 >= 1) p2 -= 1;
      const fc = Math.min(sr * 0.45, f * 1.5 + 9000 * Math.exp(-t / 0.09));
      const g = 2 * Math.sin(Math.PI * fc / sr), q = 0.55; // SVF de Chamberlin
      lp1 += g * bp; const hp = s - lp1 - q * bp; bp += g * hp; lp2 = lp1;
      const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.55);
      out[i] = 0.25 * lp2 * env;
    }
    const name = `pluck_${root}`; samples.set(name, { data: out, sampleRate: sr });
    zones.push({ sample: name, lokey: root - 3, hikey: root + 2, lovel: 1, hivel: 127, root, tune: 0, a: 0.002, h: 0, d: 0, s: 1, r: 0.25 });
  }
  zones[0].lokey = 0; zones[zones.length - 1].hikey = 127;
  return { zones, sf2: { file: null as unknown as Sf2File, samples } };
};
const decay = (lowSec: number, highSec: number) => (k: number) => Math.max(highSec, lowSec - ((lowSec - highSec) * Math.max(0, k - 36)) / 60);

const RECIPES: Recipe[] = [
  // ---------------- pianos
  { id: 'grand-piano', name: 'Piano de cola', category: 'Pianos', lic: 'pd', maxSec: decay(9, 3), release: 0.35,
    zones: () => sfz('SplendidGrandPiano/Splendid Grand Piano.sfz', (z) => thin(keepLayers(z, [0, 2, 4]), 3)) },
  { id: 'upright-piano', name: 'Piano vertical', category: 'Pianos', lic: 'vsco', maxSec: decay(7, 2.5), release: 0.3,
    zones: () => sfz('VSCO-2-CE/UprightPiano.sfz', (z) => thin(z, 2)) },
  { id: 'electric-grand', name: 'Piano eléctrico de cola', category: 'Pianos', lic: 'greg', maxSec: decay(7, 3),
    zones: () => sfz('GregSullivan.E-Pianos/CP80/CP80.sfz', (z) => thin(keepLayers(z, [0, 1, 2, 3]), 3)) },
  { id: 'tine-epiano', name: 'Piano eléctrico de púas (tipo Rhodes)', category: 'Pianos', lic: 'gu', maxSec: decay(6, 3), zones: () => gu(4) },
  { id: 'reed-epiano', name: 'Piano eléctrico de lengüetas (tipo Wurlitzer)', category: 'Pianos', lic: 'greg', maxSec: decay(6, 2.5),
    zones: () => sfz('GregSullivan.E-Pianos/Wurlitzer EP200/Wurlitzer EP200.sfz') },
  { id: 'tonewheel-organ', name: 'Órgano eléctrico', category: 'Pianos', lic: 'gu', maxSec: () => 4, zones: () => gu(16) },
  { id: 'pipe-organ', name: 'Órgano de tubos', category: 'Pianos', lic: 'vsco', maxSec: () => 6, zones: () => sfz('VSCO-2-CE/OrganLoud.sfz') },
  // ---------------- guitarras
  { id: 'acoustic-guitar', name: 'Guitarra acústica (acero)', category: 'Guitarras', lic: 'gu', maxSec: decay(5, 2.5), zones: () => gu(25) },
  { id: 'nylon-guitar', name: 'Guitarra clásica (nailon)', category: 'Guitarras', lic: 'gu', maxSec: decay(5, 2.5), zones: () => gu(24) },
  { id: 'electric-clean', name: 'Guitarra eléctrica limpia', category: 'Guitarras', lic: 'karo', maxSec: decay(5, 2.5), release: 0.15,
    zones: () => sfz('karoryfer.black-and-green-guitars/Programs/04-green_twang.sfz', (z) => thin(limitRR(z, 2), 1)) },
  { id: 'electric-distorted', name: 'Guitarra eléctrica distorsionada', category: 'Guitarras', lic: 'gu', maxSec: () => 4, zones: () => gu(30) },
  // ---------------- bajos
  { id: 'electric-bass', name: 'Bajo eléctrico (púa)', category: 'Bajos', lic: 'karo', maxSec: decay(4, 2), release: 0.12,
    zones: () => sfz('karoryfer.black-and-blue-basses/Programs/05-darkblack_pluck.sfz', (z) => shift(thin(keepLayers(limitRR(z, 2), [0, 2, 3]), 1), -12)) },
  { id: 'finger-bass', name: 'Bajo eléctrico (dedos)', category: 'Bajos', lic: 'karo', maxSec: decay(4, 2), release: 0.12,
    zones: () => sfz('karoryfer.black-and-blue-basses/Programs/03-babyblue_all.sfz', (z) => shift(thin(limitRR(z, 2), 1), -12)) },
  { id: 'acoustic-bass', name: 'Contrabajo (pizzicato)', category: 'Bajos', lic: 'karo', maxSec: decay(3.5, 2), release: 0.15,
    zones: () => sfz('karoryfer.meatbass/Programs/04_pizz.sfz', (z) => thin(keepLayers(limitRR(z, 2), [0, 2, 3]), 1)) },
  { id: 'synth-bass', name: 'Bajo de sintetizador', category: 'Bajos', lic: 'gu', maxSec: () => 3, zones: () => gu(38) },
  // ---------------- cuerdas
  { id: 'violin', name: 'Violín', category: 'Cuerdas', lic: 'vsco', maxSec: () => 6, release: 0.35, zones: () => sfz('VSCO-2-CE/SViolinVib.sfz') },
  { id: 'viola', name: 'Viola (sección)', category: 'Cuerdas', lic: 'vsco', maxSec: () => 6, release: 0.4, zones: () => sfz('VSCO-2-CE/ViolaEnsSusVib.sfz') },
  { id: 'cello', name: 'Violonchelo (sección)', category: 'Cuerdas', lic: 'vsco', maxSec: () => 6, release: 0.4, zones: () => sfz('VSCO-2-CE/CelloEnsSusVib.sfz') },
  { id: 'string-ensemble', name: 'Conjunto de cuerdas', category: 'Cuerdas', lic: 'vsco', maxSec: () => 6, release: 0.45,
    zones: async () => {
      const lo = (await sfz('VSCO-2-CE/CelloEnsSusVib.sfz')).zones.filter((z) => z.root < 57).map((z) => ({ ...z, hikey: Math.min(z.hikey, 56), lokey: Math.min(z.lokey, z.root) }));
      const hi = (await sfz('VSCO-2-CE/ViolinEnsSusVib.sfz')).zones.map((z) => ({ ...z, lokey: Math.max(z.lokey, 57) }));
      lo.forEach((z) => { if (z.lokey <= 36) z.lokey = 24; });
      return { zones: [...lo, ...hi.filter((z) => z.hikey >= 57)], base: SRC };
    } },
  // ---------------- vientos
  { id: 'flute', name: 'Flauta', category: 'Vientos', lic: 'vsco', maxSec: () => 6, release: 0.25, zones: () => sfz('VSCO-2-CE/FluteSusVib.sfz') },
  { id: 'tenor-sax', name: 'Saxofón tenor', category: 'Vientos', lic: 'vcsl', maxSec: () => 5, release: 0.2,
    zones: async () => {
      const dir = 'VCSL/Aerophones/Reed Aerophones/Tenor Saxophone/Vibrato';
      const all = (await import('fs')).readdirSync(path.join(SRC, dir)).filter((f) => f.endsWith('.wav')).sort();
      const byNote = new Map<string, string>(); for (const f of all) { const n = /_Main_([A-G]#?\d)_/.exec(f)![1]; if (!byNote.has(n)) byNote.set(n, f); }
      const zs: InstZone[] = [];
      for (const [n, f] of byNote) {
        const named = parseKey(n)! + 12; // VCSL nombra las notas con C3 = 60
        const det = detectMidi(path.join(SRC, dir, f));
        const root = det != null && Math.abs(det - named) < 0.6 ? named : named;
        const tune = det != null && Math.abs(det - named) < 0.4 ? Math.round((named - det) * 100) : 0;
        if (det == null || Math.abs(det - named) >= 0.6) console.warn(`aviso: ${f} se esperaba ${named}, detectado ${det?.toFixed(2)}`);
        zs.push({ sample: path.join(dir, f), lokey: root, hikey: root, lovel: 1, hivel: 127, root, tune, a: 0.005, s: 1, r: 0.2 });
      }
      return { zones: thin(zs, 1), base: SRC };
    } },
  { id: 'trumpet', name: 'Trompeta', category: 'Vientos', lic: 'vsco', maxSec: () => 5, release: 0.2, zones: () => sfz('VSCO-2-CE/TrumpetSus.sfz', (z) => limitRR(z, 2)) },
  { id: 'clarinet', name: 'Clarinete', category: 'Vientos', lic: 'vsco', maxSec: () => 5, release: 0.2, zones: () => sfz('VSCO-2-CE/ClarinetSus.sfz', (z) => limitRR(z, 2)) },
  // ---------------- sintes
  { id: 'synth-lead', name: 'Lead de sintetizador', category: 'Sintes', lic: 'gu', maxSec: () => 3, zones: () => gu(81) },
  { id: 'synth-pluck', name: 'Pluck de sintetizador', category: 'Sintes', lic: 'pulsar', maxSec: () => 2.5, notes: 'Muestras generadas por Pulsar Studio (sinte sustractivo renderizado), no es un oscilador en vivo.', zones: pluckSynth },
  { id: 'synth-pad', name: 'Pad cálido', category: 'Sintes', lic: 'gu', maxSec: () => 6, zones: () => gu(89) },
  { id: 'synth-ambient', name: 'Pad ambiental', category: 'Sintes', lic: 'gu', maxSec: () => 7, zones: () => gu(99) },
  { id: 'synth-analog', name: 'Polysynth analógico', category: 'Sintes', lic: 'gu', maxSec: () => 4, zones: () => gu(90) },
];

// ------------------------------------------------------------------ construcción
async function build(r: Recipe): Promise<LibraryEntry> {
  const t0 = Date.now();
  const { zones, sf2, base } = await r.zones();
  const dir = path.join(OUT, r.id); await mkdir(path.join(dir, 'samples'), { recursive: true });
  const outZones: InstZone[] = [];
  const done = new Map<string, { file: string; offShift: number; peak?: number }>();
  for (const z of zones) {
    const key = Math.round((z.lokey + z.hikey) / 2);
    const maxSec = r.maxSec(key);
    let srcName: string, sr: number, ch: number, total: number, srcData: Float32Array[] | null = null;
    if (sf2) {
      const s = sf2.samples.get(z.sample)!; srcData = [s.data]; sr = s.sampleRate; ch = 1; total = s.data.length; srcName = z.sample;
    } else {
      const p = probe(path.join(base!, z.sample)); sr = p.sr; ch = p.ch; total = Math.round(p.dur * sr); srcName = z.sample;
    }
    const looped = z.loopEnd !== undefined && z.loopEnd > 0 && z.loopStart !== undefined && z.loopStart >= 0;
    const off = Math.max(0, Math.round(z.offset ?? 0));
    const end = Math.min(total, z.end ? z.end + 1 : total);
    let len = Math.min(end - off, Math.round(maxSec * sr));
    if (looped) len = Math.min(end - off, Math.max(len, z.loopEnd! - off + 64));
    const fade = looped ? 0 : Math.min(0.3, (len / sr) * 0.15);
    const id = createHash('sha1').update(`${srcName}|${off}|${len}`).digest('hex').slice(0, 12);
    const file = `samples/${id}.flac`;
    if (!done.has(id)) {
      await convert({ src: srcData ?? path.join(base!, z.sample), srcSr: sr, offset: off, len, fade, out: path.join(dir, file) });
      done.set(id, { file, offShift: off });
    }
    const nz: InstZone = { ...z, sample: file, offset: 0, end: undefined };
    if (looped) { nz.loopStart = z.loopStart! - off; nz.loopEnd = z.loopEnd! - off; } else { delete nz.loopStart; delete nz.loopEnd; delete nz.loopSustain; }
    if (r.release) nz.r = Math.max(nz.r ?? 0, r.release);
    nz.a = Math.max(0.002, nz.a ?? 0.002);
    for (const k of Object.keys(nz) as (keyof InstZone)[]) if (nz[k] === undefined) delete nz[k];
    void ch;
    outZones.push(nz);
  }
  // normalización previa por pico (la capa más fuerte a -3 dBFS); el nivel final lo fija levelInstrument
  let maxPk = 0;
  const pk = new Map<string, number>();
  for (const z of outZones) { if (!pk.has(z.sample)) pk.set(z.sample, peakOf(path.join(dir, z.sample))); maxPk = Math.max(maxPk, pk.get(z.sample)! * (z.gain ?? 1)); }
  const norm = maxPk > 0 ? 0.7 / maxPk : 1;
  for (const z of outZones) z.gain = +((z.gain ?? 1) * norm).toFixed(5);
  const L = LIC[r.lic];
  const def: InstrumentDef = { format: 'pulsar-instrument', version: 1, id: r.id, name: r.name, category: r.category, author: L.author, license: L.license, source: L.source, notes: r.notes, vel2gain: r.vel2gain ?? 0.7, zones: outZones };
  await levelInstrument(dir, def); // volumen por sonoridad y sin silencio inicial (levels.ts)
  await writeFile(path.join(dir, 'instrument.json'), JSON.stringify(def));
  await writeFile(path.join(dir, 'LICENSE.txt'), `${r.name}\n\nLicencia: ${L.license}\nAutor: ${L.author}\nOrigen: ${L.source}\n\n${L.text}\n\nProcesado para Pulsar Studio: selección de capas/muestras, recorte de colas con fundido, FLAC 16 bits.\n`);
  const bytes = Number(execFileSync('du', ['-sb', dir]).toString().split('\t')[0]);
  console.log(`${r.id}: ${outZones.length} zonas, ${done.size} muestras, ${(bytes / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return { id: r.id, name: r.name, category: r.category, license: L.license, author: L.author, path: `${r.id}/instrument.json`, zones: outZones.length, bytes };
}

await mkdir(OUT, { recursive: true });
const entries: LibraryEntry[] = [];
let prev: LibraryEntry[] = [];
try { prev = JSON.parse(await readFile(path.join(OUT, 'index.json'), 'utf8')).instruments; } catch { /* nuevo */ }
for (const r of RECIPES) {
  if (ONLY && !ONLY.includes(r.id)) { const p = prev.find((x) => x.id === r.id); if (p) entries.push(p); continue; }
  try { entries.push(await build(r)); } catch (e: any) { console.error(`ERROR ${r.id}: ${e?.stack ?? e}`); }
}
await writeFile(path.join(OUT, 'index.json'), JSON.stringify({ format: 'pulsar-library', version: 1, name: 'Pulsar Studio — Biblioteca básica', instruments: entries }, null, 1));
console.log('total', (entries.reduce((a, e) => a + (e.bytes ?? 0), 0) / 1e6).toFixed(1), 'MB,', entries.length, 'instrumentos');
