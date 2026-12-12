// Gestión de proyectos: serialización, archivos, biblioteca local (IndexedDB) y autoguardado.
import type { Project, SampleRef } from '../state/types';
import { captureStates } from '../native/native';
import { getState, mutate, replaceProject, setState, toast, useStore } from '../state/store';
import { arrayBufferFromBase64, base64FromArrayBuffer, uid } from '../util/misc';
import { getSample, registerUserSample, generateBuiltins } from '../audio/samples';
import { newProject } from '../state/defaults';
import { migrate } from './migrate';

export const FILE_EXT = '.pulsar.json';

// ---------------- IndexedDB ----------------
const DB_NAME = 'pulsar-studio';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'name' });
      if (!d.objectStoreNames.contains('samples')) d.createObjectStore('samples', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

// ---------------- Serialización ----------------
export function serialize(p: Project, embedSamples = true): string {
  const samples: SampleRef[] = p.samples.map((s) => {
    if (s.source !== 'user' || !embedSamples) return { ...s, data: undefined };
    const e = getSample(s.id);
    return { ...s, data: e?.raw ? base64FromArrayBuffer(e.raw) : s.data, mime: e?.mime ?? s.mime };
  });
  // sólo los plugins nativos que siguen en uso (canales o slots del mixer)
  const refs = new Set<string>();
  p.channels.forEach((c) => { if (c.kind === 'plugin' && c.pluginRef) refs.add(c.pluginRef); });
  p.mixer.forEach((m) => m.fx.forEach((f) => { if (f?.type === 'plugin' && f.pluginRef) refs.add(f.pluginRef); }));
  return JSON.stringify({ ...p, samples, plugins: (p.plugins ?? []).filter((x) => refs.has(x.id)) });
}

export async function deserialize(json: string): Promise<Project> {
  const p = migrate(JSON.parse(json));
  await generateBuiltins();
  for (const s of p.samples) {
    if (s.source === 'user' && !getSample(s.id)) {
      let raw: ArrayBuffer | undefined;
      if (s.data) raw = arrayBufferFromBase64(s.data);
      else { const rec = await tx<any>('samples', 'readonly', (st) => st.get(s.id)).catch(() => null); raw = rec?.raw; }
      if (raw) { try { await registerUserSample(s.id, s.name, raw, s.mime); } catch { console.warn('No se pudo decodificar', s.name); } }
    }
    delete s.data;
  }
  return p;
}

// ---------------- Samples del usuario ----------------
export async function importAudioFiles(files: File[] | FileList): Promise<SampleRef[]> {
  const refs: SampleRef[] = [];
  for (const f of Array.from(files)) {
    if (!/^audio\//.test(f.type) && !/\.(wav|mp3|ogg|flac|aif|aiff|m4a|aac|webm|opus)$/i.test(f.name)) continue;
    const raw = await f.arrayBuffer();
    const id = uid('smp');
    try {
      await registerUserSample(id, f.name.replace(/\.[^.]+$/, ''), raw, f.type);
    } catch {
      toast(`No se pudo decodificar ${f.name}`);
      continue;
    }
    await tx('samples', 'readwrite', (s) => s.put({ id, name: f.name, raw, mime: f.type })).catch(() => {});
    refs.push({ id, name: f.name.replace(/\.[^.]+$/, ''), source: 'user', mime: f.type });
  }
  if (refs.length) {
    mutate(`Importar ${refs.length} sample(s)`, (p) => { p.samples.push(...refs); });
    toast(`${refs.length} sample(s) importado(s)`);
  }
  return refs;
}

/** Registra audio crudo (p. ej. una toma grabada) como sample de usuario persistente. */
export async function addUserSampleRaw(raw: ArrayBuffer, name: string, mime = 'audio/wav'): Promise<SampleRef> {
  const id = uid('rec');
  await registerUserSample(id, name, raw, mime);
  await tx('samples', 'readwrite', (s) => s.put({ id, name: name + '.wav', raw, mime })).catch(() => {});
  return { id, name, source: 'user', mime };
}

/** Asegura que un sample (incorporado o de usuario) figure en el proyecto. */
export function ensureSampleRef(p: Project, id: string, name: string) {
  if (p.samples.some((s) => s.id === id)) return;
  p.samples.push(id.startsWith('b:') ? { id, name, source: 'builtin', key: id.slice(2) } : { id, name, source: 'user' });
}

// ---------------- Archivos ----------------
/** Nombre de archivo seguro: Chrome descarta el nombre sugerido (y usa "download") si lleva caracteres no ASCII. */
export function safeFileName(name: string) {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[·•–—]/g, '-').replace(/[^\x20-\x7e]/g, '_').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim() || 'export';
}
function download(blob: Blob, name: string) {
  name = safeFileName(name);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
export { download };

let fileHandle: any = null;

export async function saveProject(saveAs = false) {
  await captureStates(); // estado actual de los plugins nativos (VST3/AU) dentro del proyecto
  const p = getState().project;
  const json = serialize(p);
  const name = (p.name || 'proyecto').replace(/[\\/:*?"<>|]/g, '_') + FILE_EXT;
  const w = window as any;
  try {
    if (w.showSaveFilePicker) {
      if (!fileHandle || saveAs) fileHandle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Proyecto Pulsar', accept: { 'application/json': ['.json'] } }] });
      const ws = await fileHandle.createWritable(); await ws.write(json); await ws.close();
    } else {
      download(new Blob([json], { type: 'application/json' }), name);
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return;
    download(new Blob([json], { type: 'application/json' }), name);
  }
  await saveToLibrary(p).catch(() => {});
  setState({ dirty: false, filePath: name });
  toast(`Proyecto guardado: ${name}`);
}

export async function openProjectFile(file: File) {
  const p = await deserialize(await file.text());
  fileHandle = null;
  replaceProject(p, file.name);
  toast(`Proyecto abierto: ${p.name}`);
}

export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.onchange = () => res(Array.from(i.files ?? []));
    i.click();
  });
}

export async function openProjectDialog() {
  const [f] = await pickFile('.json,application/json');
  if (f) await openProjectFile(f).catch((e) => toast(String(e.message ?? e)));
}

export function newProjectAction() {
  const p = newProject();
  fileHandle = null;
  replaceProject(p, null);
  toast('Proyecto nuevo');
}

// ---------------- Biblioteca local (carpeta "Projects" del Browser) ----------------
export interface LibEntry { name: string; savedAt: number }
export async function saveToLibrary(p: Project) {
  // Los samples de usuario ya están en IndexedDB: no se incrustan.
  await tx('projects', 'readwrite', (s) => s.put({ name: p.name || 'Sin título', savedAt: Date.now(), data: serialize(p, false) }));
  libListeners.forEach((f) => f());
}
export async function listLibrary(): Promise<LibEntry[]> {
  const all = await tx<any[]>('projects', 'readonly', (s) => s.getAll()).catch(() => []);
  return all.map((x) => ({ name: x.name, savedAt: x.savedAt })).sort((a, b) => b.savedAt - a.savedAt);
}
export async function loadFromLibrary(name: string) {
  const rec = await tx<any>('projects', 'readonly', (s) => s.get(name));
  if (!rec) return;
  const p = await deserialize(rec.data);
  fileHandle = null;
  replaceProject(p, name);
  toast(`Proyecto abierto: ${name}`);
}
export async function deleteFromLibrary(name: string) {
  await tx('projects', 'readwrite', (s) => s.delete(name));
  libListeners.forEach((f) => f());
}
const libListeners = new Set<() => void>();
export const onLibraryChanged = (f: () => void) => { libListeners.add(f); return () => { libListeners.delete(f); }; };

export async function loadUserSamplesFromDb(): Promise<{ id: string; name: string }[]> {
  const all = await tx<any[]>('samples', 'readonly', (s) => s.getAll()).catch(() => []);
  const out: { id: string; name: string }[] = [];
  for (const r of all) {
    if (!getSample(r.id)) { try { await registerUserSample(r.id, r.name.replace(/\.[^.]+$/, ''), r.raw, r.mime); } catch { continue; } }
    out.push({ id: r.id, name: r.name.replace(/\.[^.]+$/, '') });
  }
  return out;
}

// ---------------- Autoguardado ----------------
let autosaveTimer: any = null;
export function startAutosave() {
  const run = async () => {
    const s = getState();
    if (s.dirty) {
      await captureStates();
      await tx('kv', 'readwrite', (st) => st.put({ at: Date.now(), data: serialize(getState().project, false) }, 'autosave')).catch(() => {});
      setState({ hint: `Autoguardado ${new Date().toLocaleTimeString()}` });
    }
  };
  const schedule = () => {
    clearInterval(autosaveTimer);
    const sec = getState().prefs.autosaveSec;
    if (sec > 0) autosaveTimer = setInterval(run, sec * 1000);
  };
  schedule();
  useStore.subscribe((s, p) => { if (s.prefs.autosaveSec !== p.prefs.autosaveSec) schedule(); });
  window.addEventListener('beforeunload', (e) => {
    const s = getState();
    if (s.dirty) {
      void run();
      e.preventDefault();
    }
  });
  // escritorio: al cerrar con la X y elegir «Guardar», se guarda y la ventana se cierra si el guardado terminó
  // (sin un clic del usuario la página no puede abrir el selector de archivos: si el proyecto aún no tiene archivo,
  // el diálogo «Guardar como» lo abre el proceso principal)
  const app = (window as any).pulsarApp as { onSaveAndClose(cb: () => void): void; closeNow(): void; saveFile(name: string, data: string): Promise<string | null> } | undefined;
  app?.onSaveAndClose(async () => {
    try {
      if (fileHandle) await saveProject(false);
      else {
        await captureStates();
        const p = getState().project;
        const name = (p.name || 'proyecto').replace(/[\\/:*?"<>|]/g, '_') + FILE_EXT;
        const saved = await app.saveFile(name, serialize(p));
        if (!saved) return; // cancelado: la ventana sigue abierta
        await saveToLibrary(p).catch(() => {});
        setState({ dirty: false, filePath: saved.split(/[\\/]/).pop() ?? name });
      }
    } catch (e: any) { toast(`No se pudo guardar: ${e?.message ?? e}`); return; }
    if (!getState().dirty) app.closeNow();
  });
}

export async function restoreAutosave(): Promise<boolean> {
  const rec = await tx<any>('kv', 'readonly', (s) => s.get('autosave')).catch(() => null);
  if (!rec?.data) return false;
  try {
    const p = await deserialize(rec.data);
    replaceProject(p, null);
    setState({ dirty: true });
    toast(`Sesión restaurada (autoguardado ${new Date(rec.at).toLocaleString()})`);
    return true;
  } catch { return false; }
}
export async function clearAutosave() { await tx('kv', 'readwrite', (s) => s.delete('autosave')).catch(() => {}); }
