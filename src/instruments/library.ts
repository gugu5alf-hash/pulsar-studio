// Bibliotecas de instrumentos multisample: catálogo, carga bajo demanda e instrumentos importados (SFZ / SF2).
// - Escritorio: la biblioteca incluida y la del usuario se leen por el protocolo pulsar-lib:// (Electron) y el
//   motor nativo carga los archivos directamente de disco.
// - Web: la biblioteca incluida se sirve junto a la página (carpeta instruments/); los importados se guardan en
//   IndexedDB del navegador.
import { create } from 'zustand';
import type { InstrumentDef, LibraryEntry, InstZone } from './types';
import { parseSfz } from './sfz';
import { parseSf2, type Sf2Sample } from './sf2';

interface LibApi { dirs(): Promise<{ builtin: string; user: string }>; pick(kind: 'sfz' | 'sf2' | 'folder'): Promise<{ url: string; file: string; name: string } | null>; write(rel: string, data: ArrayBuffer | string): Promise<string>; remove(id: string): Promise<boolean>; path(url: string): Promise<string | null> }
export const libApi = (): LibApi | undefined => (window as any).pulsarLib;
export const isDesktopLib = () => !!libApi();

export interface InstState {
  builtin: LibraryEntry[]; user: LibraryEntry[]; ready: boolean; error: string;
  status: Record<string, 'loading' | 'ready' | 'error'>; errors: Record<string, string>; progress: Record<string, number>;
}
export const useInstruments = create<InstState>(() => ({ builtin: [], user: [], ready: false, error: '', status: {}, errors: {}, progress: {} }));

/** Referencia guardada en el proyecto: "lib:<id>" (biblioteca incluida) o "user:<id>" (importado). */
export const refOf = (scope: 'lib' | 'user', id: string) => `${scope}:${id}`;
const split = (ref: string) => { const i = ref.indexOf(':'); return { scope: ref.slice(0, i) as 'lib' | 'user', id: ref.slice(i + 1) }; };
export function entryOf(ref: string): LibraryEntry | undefined { const { scope, id } = split(ref); const s = useInstruments.getState(); return (scope === 'lib' ? s.builtin : s.user).find((e) => e.id === id); }

function baseUrl(scope: 'lib' | 'user') {
  if (isDesktopLib()) return scope === 'lib' ? 'pulsar-lib://builtin/' : 'pulsar-lib://user/';
  return scope === 'lib' ? new URL('instruments/', location.href).toString() : 'idb://user/';
}

// ------------------------------------------------------------------ IndexedDB (instrumentos importados en la web)
let dbp: Promise<IDBDatabase> | null = null;
function db() {
  dbp ??= new Promise((res, rej) => { const r = indexedDB.open('pulsar-instruments', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return dbp;
}
async function idbGet(key: string): Promise<ArrayBuffer | string | undefined> { const d = await db(); return new Promise((res, rej) => { const r = d.transaction('files').objectStore('files').get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function idbPut(key: string, v: ArrayBuffer | string) { const d = await db(); return new Promise<void>((res, rej) => { const t = d.transaction('files', 'readwrite'); t.objectStore('files').put(v, key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }
async function idbDelPrefix(prefix: string) { const d = await db(); return new Promise<void>((res, rej) => { const t = d.transaction('files', 'readwrite'); const st = t.objectStore('files'); const r = st.openCursor(); r.onsuccess = () => { const c = r.result; if (!c) return; if (String(c.key).startsWith(prefix)) c.delete(); c.continue(); }; t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); }

async function fetchBin(url: string): Promise<ArrayBuffer> {
  if (url.startsWith('idb://')) { const v = await idbGet(url.slice(6)); if (v == null) throw new Error('no encontrado: ' + url); return typeof v === 'string' ? new TextEncoder().encode(v).buffer as ArrayBuffer : v; }
  const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.arrayBuffer();
}
async function fetchText(url: string) { return new TextDecoder().decode(await fetchBin(url)); }

// ------------------------------------------------------------------ catálogo
export async function loadCatalog() {
  const out: Partial<InstState> = { ready: true, error: '' };
  try { out.builtin = JSON.parse(await fetchText(baseUrl('lib') + 'index.json')).instruments; }
  catch (e: any) { out.builtin = []; out.error = `No se encontró la biblioteca de instrumentos (${e?.message ?? e}). ${isDesktopLib() ? 'Reinstala la aplicación o comprueba la carpeta instruments/.' : 'La versión web necesita servirse por http(s) junto a la carpeta instruments/.'}`; }
  try { out.user = JSON.parse(await fetchText(baseUrl('user') + 'index.json')).instruments; } catch { out.user = []; }
  useInstruments.setState(out);
}

// ------------------------------------------------------------------ definiciones y muestras
const defs = new Map<string, Promise<InstrumentDef>>();
export function getDef(ref: string): Promise<InstrumentDef> {
  let p = defs.get(ref);
  if (!p) {
    const { scope } = split(ref); const e = entryOf(ref);
    p = e ? fetchText(baseUrl(scope) + e.path).then((t) => JSON.parse(t) as InstrumentDef) : Promise.reject(new Error(`instrumento no instalado: ${ref}`));
    p.catch(() => defs.delete(ref));
    defs.set(ref, p);
  }
  return p;
}
/** URL de una muestra de un instrumento. */
export function sampleUrl(ref: string, file: string) { const { scope } = split(ref); const e = entryOf(ref)!; const dir = e.path.slice(0, e.path.lastIndexOf('/') + 1); return baseUrl(scope) + dir + file; }
/** Ruta de disco de una muestra (motor nativo). */
export async function samplePath(ref: string, file: string) { return libApi()!.path(sampleUrl(ref, file)); }

export interface LoadedInstrument { ref: string; def: InstrumentDef; buffers: Map<string, AudioBuffer>; fileSr: Map<string, number> }
const loaded = new Map<string, Promise<LoadedInstrument>>();
const ready = new Map<string, LoadedInstrument>();
export function loadedInstrument(ref: string) { return ready.get(ref); }

/** Frecuencia de muestreo original de un archivo (los puntos de bucle están en frames del archivo). */
export function fileSampleRate(ab: ArrayBuffer): number | undefined {
  const dv = new DataView(ab); const tag = (o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  try {
    if (tag(0) === 'fLaC') { return (dv.getUint8(18) << 12) | (dv.getUint8(19) << 4) | (dv.getUint8(20) >> 4); }
    if (tag(0) === 'RIFF' && tag(8) === 'WAVE') { let o = 12; while (o + 8 < ab.byteLength) { const id = tag(o), sz = dv.getUint32(o + 4, true); if (id === 'fmt ') return dv.getUint32(o + 12, true); o += 8 + sz + (sz & 1); } }
    if (tag(0) === 'OggS') { const s = new Uint8Array(ab, 0, Math.min(ab.byteLength, 256)); for (let i = 0; i < s.length - 16; i++) if (s[i] === 1 && s[i + 1] === 0x76 && s[i + 2] === 0x6f) return dv.getUint32(i + 12, true); }
    if (tag(0) === 'FORM') { let o = 12; while (o + 8 < ab.byteLength) { const id = tag(o), sz = dv.getUint32(o + 4); if (id === 'COMM') { const e = dv.getUint16(o + 16) - 16383; const m = dv.getUint32(o + 18); return Math.round(m * Math.pow(2, e - 31)); } o += 8 + sz + (sz & 1); } }
  } catch { /* formato desconocido */ }
  return undefined;
}

const decoders = new Map<number, BaseAudioContext>();
function decoderFor(sr: number, fallback: BaseAudioContext) {
  if (sr < 3000 || sr > 768000) return fallback;
  let c = decoders.get(sr); if (!c) { try { c = new OfflineAudioContext(1, 1, sr); } catch { c = fallback; } decoders.set(sr, c); }
  return c;
}
/** Carga y decodifica todas las muestras de los instrumentos multisample que usa un proyecto. */
export async function ensureProjectInstruments(channels: { kind: string; instrumentId?: string }[], ctx: BaseAudioContext) {
  const refs = [...new Set(channels.filter((c) => c.kind === 'multi' && c.instrumentId).map((c) => c.instrumentId!))];
  await Promise.all(refs.map((r) => ensureLoaded(r, ctx).catch(() => null)));
}

/** Carga y decodifica todas las muestras (motor Web Audio). */
export function ensureLoaded(ref: string, ctx: BaseAudioContext): Promise<LoadedInstrument> {
  let p = loaded.get(ref);
  if (!p) {
    p = (async () => {
      useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'loading' }, progress: { ...s.progress, [ref]: 0 } }));
      const def = await getDef(ref);
      const files = [...new Set(def.zones.map((z) => z.sample))];
      const buffers = new Map<string, AudioBuffer>(); const fileSr = new Map<string, number>();
      let done = 0;
      const work = async (f: string) => {
        const ab = await fetchBin(sampleUrl(ref, f));
        const sr = fileSampleRate(ab);
        fileSr.set(f, sr ?? ctx.sampleRate);
        // se decodifica a la frecuencia del archivo: la reproducción remuestrea igual que el motor nativo
        buffers.set(f, await decoderFor(sr ?? ctx.sampleRate, ctx).decodeAudioData(ab));
        done++;
        if (done % 8 === 0 || done === files.length) useInstruments.setState((s) => ({ progress: { ...s.progress, [ref]: done / files.length } }));
      };
      // 6 descargas/decodificaciones a la vez
      const q = [...files]; await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) await work(q.shift()!); }));
      const li = { ref, def, buffers, fileSr };
      ready.set(ref, li);
      useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'ready' } }));
      return li;
    })();
    p.catch((e) => { loaded.delete(ref); useInstruments.setState((s) => ({ status: { ...s.status, [ref]: 'error' }, errors: { ...s.errors, [ref]: String(e?.message ?? e) } })); });
    loaded.set(ref, p);
  }
  return p;
}

/** Zonas que suenan para una nota (misma regla que el motor nativo, Engine.h startMulti). */
export function zonesFor(def: InstrumentDef, key: number, vel01: number, seq: number): InstZone[] {
  const vel = Math.max(1, Math.min(127, Math.round(vel01 * 127)));
  return def.zones.filter((z) => key >= z.lokey && key <= z.hikey && vel >= z.lovel && vel <= z.hivel && (!(z.seqLength! > 1) || (seq % z.seqLength!) + 1 === (z.seqPosition ?? 1)));
}

// ------------------------------------------------------------------ importar
export interface ImportResult { ref: string; name: string; zones: number; warnings: string[] }
const slug = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'instrumento';

async function saveUser(id: string, files: { rel: string; data: ArrayBuffer | string }[], def: InstrumentDef) {
  const write = async (rel: string, data: ArrayBuffer | string) => { if (isDesktopLib()) await libApi()!.write(rel, data); else await idbPut(`user/${rel}`, data); };
  for (const f of files) await write(`${id}/${f.rel}`, f.data);
  await write(`${id}/instrument.json`, JSON.stringify(def));
  const st = useInstruments.getState();
  const entry: LibraryEntry = { id, name: def.name, category: def.category, license: def.license ?? 'desconocida', path: `${id}/instrument.json`, zones: def.zones.length };
  const user = [...st.user.filter((e) => e.id !== id), entry];
  await write('index.json', JSON.stringify({ format: 'pulsar-library', version: 1, name: 'Instrumentos importados', instruments: user }));
  defs.delete(refOf('user', id)); loaded.delete(refOf('user', id)); ready.delete(refOf('user', id));
  useInstruments.setState({ user });
}
const uniqueId = (base: string) => { const used = new Set(useInstruments.getState().user.map((e) => e.id)); let id = base, n = 2; while (used.has(id)) id = `${base}-${n++}`; return id; };

function wavFrom(s: Sf2Sample): ArrayBuffer {
  const n = s.data.length; const b = new ArrayBuffer(44 + n * 2); const dv = new DataView(b);
  const w = (o: number, t: string) => { for (let i = 0; i < 4; i++) dv.setUint8(o + i, t.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, s.sampleRate, true); dv.setUint32(28, s.sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(s.data[i] * 32767))), true);
  return b;
}

/** Importa un SF2: un instrumento por preset elegido. `buf` es el archivo completo. */
export async function importSf2(buf: ArrayBuffer, fileName: string, presetIndexes?: number[]): Promise<ImportResult[]> {
  const sf = parseSf2(buf);
  const pick = presetIndexes ?? sf.presets.slice(0, 1).map((p) => p.index);
  const res: ImportResult[] = [];
  for (const pi of pick) {
    const b = sf.build(pi);
    const id = uniqueId(slug(`${fileName.replace(/\.sf2$/i, '')}-${b.def.name}`));
    const files: { rel: string; data: ArrayBuffer }[] = [];
    const nameOf = new Map<string, string>();
    let i = 0;
    for (const [k, s] of b.samples) { const rel = `samples/${String(i++).padStart(4, '0')}.wav`; nameOf.set(k, rel); files.push({ rel, data: wavFrom(s) }); }
    const def: InstrumentDef = { ...b.def, id, name: b.def.name, category: 'Importados', license: sf.info.ICOP ? `ver copyright del SF2: ${sf.info.ICOP}` : 'la del archivo SF2 original', author: sf.info.IENG ?? '', source: fileName, zones: b.def.zones.map((z) => ({ ...z, sample: nameOf.get(z.sample)! })) };
    await saveUser(id, files, def);
    res.push({ ref: refOf('user', id), name: def.name, zones: def.zones.length, warnings: b.warnings });
  }
  return res;
}
export function sf2Presets(buf: ArrayBuffer) { const sf = parseSf2(buf); return { presets: sf.presets, info: sf.info }; }

/** Importa un SFZ. `read` devuelve el contenido de un archivo relativo a la carpeta raíz (texto o binario). */
export async function importSfz(sfzRel: string, readBin: (rel: string) => Promise<ArrayBuffer | null>, name?: string): Promise<ImportResult> {
  const r = await parseSfz(sfzRel, async (p) => { const b = await readBin(p); return b ? new TextDecoder('latin1').decode(b) : null; });
  const base = (name ?? sfzRel.split('/').pop()!.replace(/\.sfz$/i, ''));
  const id = uniqueId(slug(base));
  const files: { rel: string; data: ArrayBuffer }[] = [];
  const map = new Map<string, string>(); const missing: string[] = [];
  let i = 0;
  for (const s of r.samples) {
    const data = await readBin(s);
    if (!data) { missing.push(s); continue; }
    const ext = (s.split('.').pop() ?? 'wav').toLowerCase();
    const rel = `samples/${String(i++).padStart(4, '0')}.${ext}`; map.set(s, rel); files.push({ rel, data });
  }
  const zones = r.def.zones.filter((z) => map.has(z.sample)).map((z) => ({ ...z, sample: map.get(z.sample)! }));
  if (missing.length) r.warnings.push(`${missing.length} muestras no encontradas (p. ej. ${missing[0]})`);
  if (!zones.length) throw new Error('El SFZ no tiene regiones que se puedan reproducir' + (r.warnings.length ? `: ${r.warnings.join('; ')}` : ''));
  const def: InstrumentDef = { ...r.def, id, name: base, category: 'Importados', license: 'la del SFZ original', source: sfzRel, zones };
  await saveUser(id, files, def);
  return { ref: refOf('user', id), name: base, zones: zones.length, warnings: r.warnings };
}

export async function removeUserInstrument(id: string) {
  if (isDesktopLib()) await libApi()!.remove(id); else await idbDelPrefix(`user/${id}/`);
  const user = useInstruments.getState().user.filter((e) => e.id !== id);
  const data = JSON.stringify({ format: 'pulsar-library', version: 1, name: 'Instrumentos importados', instruments: user });
  if (isDesktopLib()) await libApi()!.write('index.json', data); else await idbPut('user/index.json', data);
  useInstruments.setState({ user });
}

/** Lectura de archivos elegidos en el navegador (input type=file con carpeta) o en el diálogo de escritorio. */
export function readerFromFileList(files: FileList | File[]) {
  const byPath = new Map<string, File>();
  for (const f of Array.from(files)) byPath.set(((f as any).webkitRelativePath || f.name).replace(/\\/g, '/'), f);
  // sin distinguir mayúsculas (muchos SFZ se escribieron en Windows)
  const lower = new Map([...byPath].map(([k, v]) => [k.toLowerCase(), v]));
  return async (rel: string) => { const f = byPath.get(rel) ?? lower.get(rel.toLowerCase()); return f ? f.arrayBuffer() : null; };
}
export function readerFromUrl(base: string) {
  return async (rel: string) => { try { return await fetchBin(base + rel.split('/').map(encodeURIComponent).join('/')); } catch { return null; } };
}
