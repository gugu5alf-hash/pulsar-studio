import { create } from 'zustand';
import { produce, setAutoFreeze } from 'immer';
import type { Id, Project } from './types';
import { newProject } from './defaults';

setAutoFreeze(false);

export type WinId = 'playlist' | 'channelRack' | 'pianoRoll' | 'mixer' | 'history' | 'prefs' | 'shortcuts' | 'export' | string;

export interface WinState { open: boolean; x: number; y: number; w: number; h: number; z: number; max: boolean }

export interface Prefs {
  lookaheadMs: number; // ventana de planificación del motor
  autosaveSec: number; // 0 = desactivado
  metronomeVol: number;
  uiScale: number;
  showHints: boolean;
  defaultMixerTracks: number;
  countIn: boolean;
  followPlayhead: boolean;
  sampleRate: number; // 0 = la del sistema (se aplica al reiniciar el motor)
  latencyMs: number; // -1 = automática; compensación de latencia de grabación
  audioBackend: 'auto' | 'native' | 'web'; // escritorio: motor nativo (ASIO/WASAPI/CoreAudio/JACK) o Web Audio
}

export const DEFAULT_PREFS: Prefs = {
  lookaheadMs: 120, autosaveSec: 30, metronomeVol: 0.5, uiScale: 1, showHints: true,
  defaultMixerTracks: 16, countIn: false, followPlayhead: true, sampleRate: 0, latencyMs: -1, audioBackend: 'auto',
};

export type PlayState = 'stopped' | 'playing' | 'paused';
export type Tool = 'draw' | 'paint' | 'select' | 'erase' | 'slice' | 'mute';

export interface ClipSource { kind: 'pattern' | 'audio' | 'automation'; id: Id }

interface HistEntry { project: Project; label: string; gesture?: boolean }

export interface AppState {
  project: Project;
  past: HistEntry[];
  future: HistEntry[];
  dirty: boolean;
  filePath: string | null; // nombre del archivo actual

  // Transporte (espejo del motor para la UI)
  playState: PlayState;
  mode: 'pattern' | 'song';
  recording: boolean;
  metronome: boolean;

  // Selecciones
  selectedChannel: Id | null;
  selectedChannels: Id[];
  selectedMixer: number;
  pianoChannel: Id | null;
  selNotes: Id[];
  selClips: Id[];
  clipSource: ClipSource | null;

  // Herramientas
  plTool: Tool;
  prTool: Tool;
  plSnap: string;
  prSnap: string;
  scaleRoot: number;
  scaleName: string;

  // Ventanas
  windows: Record<WinId, WinState>;
  zTop: number;
  browserOpen: boolean;
  browserWidth: number;
  pluginWindows: string[]; // 'ch:<id>' | 'fx:<track>:<slot>' | 'auto:<id>'
  hint: string;
  prefs: Prefs;
  toast: string | null;
  typingKeyboard: boolean; // teclado del PC como piano
}

const LAYOUT_KEY = 'pulsar.layout.v1';
const savedLayout = loadJSON(LAYOUT_KEY, defaultWindows());
const PREFS_KEY = 'pulsar.prefs.v1';

export function defaultWindows(): Record<WinId, WinState> {
  return {
    playlist: { open: true, x: 0, y: 0, w: 1360, h: 600, z: 1, max: false },
    channelRack: { open: true, x: 180, y: 70, w: 720, h: 300, z: 3, max: false },
    pianoRoll: { open: false, x: 160, y: 40, w: 900, h: 520, z: 2, max: false },
    mixer: { open: false, x: 40, y: 300, w: 1250, h: 430, z: 2, max: false },
    history: { open: false, x: 700, y: 80, w: 280, h: 360, z: 2, max: false },
    prefs: { open: false, x: 300, y: 80, w: 460, h: 420, z: 2, max: false },
    shortcuts: { open: false, x: 260, y: 40, w: 560, h: 520, z: 2, max: false },
    export: { open: false, x: 320, y: 50, w: 540, h: 600, z: 2, max: false },
    midi: { open: false, x: 360, y: 70, w: 520, h: 440, z: 2, max: false },
    recorder: { open: false, x: 300, y: 60, w: 640, h: 380, z: 2, max: false },
    clipProps: { open: false, x: 340, y: 90, w: 700, h: 330, z: 2, max: false },
    nativeBrowser: { open: false, x: 300, y: 70, w: 760, h: 460, z: 2, max: false },
    keyboard: { open: false, x: 180, y: 520, w: 1000, h: 250, z: 2, max: false },
  };
}

function loadJSON<T>(key: string, fallback: T): T {
  try { const s = localStorage.getItem(key); if (s) return { ...fallback, ...JSON.parse(s) }; } catch { /* sin almacenamiento */ }
  return fallback;
}

const initialProject = newProject();

export const useStore = create<AppState>(() => ({
  project: initialProject,
  past: [],
  future: [],
  dirty: false,
  filePath: null,
  playState: 'stopped',
  mode: 'pattern',
  recording: false,
  metronome: false,
  selectedChannel: initialProject.channels[0]?.id ?? null,
  selectedChannels: [],
  selectedMixer: 1,
  pianoChannel: initialProject.channels[0]?.id ?? null,
  selNotes: [],
  selClips: [],
  clipSource: { kind: 'pattern', id: initialProject.patterns[0].id },
  plTool: 'draw',
  prTool: 'draw',
  plSnap: 'bar',
  prSnap: 'step',
  scaleRoot: 0,
  scaleName: 'Cromática',
  windows: savedLayout,
  // por encima de todas las ventanas guardadas: si no, tras reiniciar una ventana no pasaba al frente al abrirla
  zTop: Math.max(10, ...Object.values(savedLayout).map((w) => w?.z ?? 0)),
  browserOpen: true,
  browserWidth: 230,
  pluginWindows: [],
  hint: '',
  prefs: { ...DEFAULT_PREFS, ...loadJSON(PREFS_KEY, DEFAULT_PREFS) },
  toast: null,
  typingKeyboard: false,
}));

export const getState = useStore.getState;
export const setState = useStore.setState;
export const proj = () => useStore.getState().project;

const MAX_HISTORY = 200;

/** Cambia el proyecto y registra un paso en el historial (deshacer). */
export function mutate(label: string, fn: (p: Project) => void) {
  const s = getState();
  const next = produce(s.project, fn);
  if (next === s.project) return;
  setState({
    project: next,
    past: [...prunePast(s.past, s.project).slice(-MAX_HISTORY + 1), { project: s.project, label }],
    future: [],
    dirty: true,
  });
}

/** Cambia el proyecto sin crear paso de historial (arrastres continuos). Usar checkpoint() al inicio. */
export function mutateSilent(fn: (p: Project) => void) {
  const s = getState();
  const next = produce(s.project, fn);
  if (next === s.project) return;
  // el primer cambio de un gesto (tras checkpoint) invalida lo que había para rehacer
  const last = s.past[s.past.length - 1];
  if (last?.gesture && s.future.length) setState({ project: next, dirty: true, future: [] });
  else setState({ project: next, dirty: true });
}

/** Historial sin los pasos que no cambiaron nada (un clic que abrió un gesto sin mover nada). */
export function prunePast(past: HistEntry[], current: Project): HistEntry[] {
  let n = past.length;
  while (n > 0 && past[n - 1].project === current) n--;
  return n === past.length ? past : past.slice(0, n);
}

/** Guarda el estado actual en el historial antes de un gesto continuo (arrastrar knob, mover notas...). */
export function checkpoint(label: string) {
  const s = getState();
  // no borra lo que hay para rehacer: un clic sin cambios no debe perderlo (lo borra el primer cambio real)
  setState({ past: [...prunePast(s.past, s.project).slice(-MAX_HISTORY + 1), { project: s.project, label, gesture: true }] });
}

export function undo() {
  const s = getState();
  const past = prunePast(s.past, s.project); // un gesto que no cambió nada no cuenta como paso
  const prev = past[past.length - 1];
  if (!prev) { if (past !== s.past) setState({ past }); return; }
  setState({ project: prev.project, past: past.slice(0, -1), future: [{ project: s.project, label: prev.label }, ...s.future], dirty: true });
  hint(`Deshacer: ${prev.label}`);
}

export function redo() {
  const s = getState();
  const nxt = s.future[0];
  if (!nxt) return;
  setState({ project: nxt.project, future: s.future.slice(1), past: [...s.past, { project: s.project, label: nxt.label }], dirty: true });
  hint(`Rehacer: ${nxt.label}`);
}

export function jumpHistory(index: number) {
  // index en past: restaurar el estado ANTERIOR a ese paso
  const s = getState();
  const steps = prunePast(s.past, s.project).length - index;
  for (let i = 0; i < steps; i++) undo();
}

export function replaceProject(p: Project, filePath: string | null = null) {
  setState({
    project: p, past: [], future: [], dirty: false, filePath,
    selectedChannel: p.channels[0]?.id ?? null, pianoChannel: p.channels[0]?.id ?? null,
    selNotes: [], selClips: [], selectedChannels: [],
    clipSource: p.patterns[0] ? { kind: 'pattern', id: p.patterns[0].id } : null,
  });
}

let hintTimer: any;
export function hint(text: string) {
  setState({ hint: text });
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => { if (getState().hint === text) setState({ hint: '' }); }, 4000);
}

let toastTimer: any;
export function toast(text: string) {
  setState({ toast: text });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), 2600);
}

// ---------- Ventanas ----------
export function openWindow(id: WinId, toggle = false) {
  const s = getState();
  const w = s.windows[id] ?? defaultWindows()[id] ?? { open: false, x: 200, y: 80, w: 500, h: 360, z: 1, max: false };
  const open = toggle ? !(w.open && w.z === s.zTop) : true;
  const zTop = s.zTop + 1;
  setState({ windows: { ...s.windows, [id]: { ...w, open, z: zTop } }, zTop });
}
export function closeWindow(id: WinId) {
  const s = getState();
  if (!s.windows[id]) return;
  setState({ windows: { ...s.windows, [id]: { ...s.windows[id], open: false } } });
}
export function focusWindow(id: WinId) {
  const s = getState();
  const w = s.windows[id];
  if (!w || w.z === s.zTop) return;
  setState({ windows: { ...s.windows, [id]: { ...w, z: s.zTop + 1 } }, zTop: s.zTop + 1 });
}
export function setWindow(id: WinId, patch: Partial<WinState>) {
  const s = getState();
  setState({ windows: { ...s.windows, [id]: { ...s.windows[id], ...patch } } });
}

export function openPlugin(key: string) {
  // canales y efectos nativos abren la ventana del plugin (nplug:<id>)
  const pj = getState().project;
  if (key.startsWith('ch:')) { const ch = pj.channels.find((c) => c.id === key.slice(3)); if (ch?.kind === 'plugin' && ch.pluginRef) key = `nplug:${ch.pluginRef}`; }
  else if (key.startsWith('fx:')) { const [, a, b] = key.split(':'); const f = pj.mixer.find((m) => m.id === +a)?.fx[+b]; if (f?.type === 'plugin' && f.pluginRef) key = `nplug:${f.pluginRef}`; }
  const s = getState();
  if (!s.windows[key]) {
    const n = s.pluginWindows.length;
    const isCh = key.startsWith('ch:');
    const isAuto = key.startsWith('auto:') || key.startsWith('nplug:');
    setState({ windows: { ...s.windows, [key]: { open: true, x: 260 + n * 24, y: 60 + n * 24, w: isAuto ? 640 : isCh ? 520 : 470, h: isAuto ? 300 : isCh ? 340 : 270, z: s.zTop + 1, max: false } } });
  }
  if (!getState().pluginWindows.includes(key)) setState({ pluginWindows: [...getState().pluginWindows, key] });
  openWindow(key);
}
export function closePlugin(key: string) {
  const s = getState();
  setState({ pluginWindows: s.pluginWindows.filter((k) => k !== key) });
  closeWindow(key);
}

// Persistencia del layout y preferencias
useStore.subscribe((s, prev) => {
  if (s.windows !== prev.windows) {
    const core: Record<string, WinState> = {};
    for (const k of Object.keys(defaultWindows())) if (s.windows[k]) core[k] = s.windows[k];
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(core)); } catch { /* */ }
  }
  if (s.prefs !== prev.prefs) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(s.prefs)); } catch { /* */ } }
});

// ---------- Selectores útiles ----------
export const currentPattern = (p: Project = proj()) => p.patterns.find((x) => x.id === p.currentPattern) ?? p.patterns[0];
