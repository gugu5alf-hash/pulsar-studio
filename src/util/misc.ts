import { current, isDraft } from 'immer';
let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}${counter.toString(36)}`;
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// Convención de octavas: MIDI 60 = C5 (como en muchos DAW basados en patrones)
export function noteName(midi: number): string {
  return NOTE_NAMES[midi % 12] + Math.floor(midi / 12);
}
export const isBlackKey = (midi: number) => [1, 3, 6, 8, 10].includes(midi % 12);

export const SCALES: Record<string, number[]> = {
  'Cromática': [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  'Mayor': [0, 2, 4, 5, 7, 9, 11],
  'Menor natural': [0, 2, 3, 5, 7, 8, 10],
  'Menor armónica': [0, 2, 3, 5, 7, 8, 11],
  'Menor melódica': [0, 2, 3, 5, 7, 9, 11],
  'Dórica': [0, 2, 3, 5, 7, 9, 10],
  'Frigia': [0, 1, 3, 5, 7, 8, 10],
  'Lidia': [0, 2, 4, 6, 7, 9, 11],
  'Mixolidia': [0, 2, 4, 5, 7, 9, 10],
  'Pentatónica mayor': [0, 2, 4, 7, 9],
  'Pentatónica menor': [0, 3, 5, 7, 10],
  'Blues': [0, 3, 5, 6, 7, 10],
};

export const PALETTE = [
  '#5f9e6e', '#6e8fb8', '#b8875f', '#a46eb8', '#b85f6e', '#5fa8b0', '#b0a85f', '#7a7fc4',
  '#c47a9e', '#7fb35a', '#c48f45', '#5a8cc4', '#9b6bd1', '#d16b6b', '#4fb39a', '#a3a3a3',
];
export const pickColor = (i: number) => PALETTE[((i % PALETTE.length) + PALETTE.length) % PALETTE.length];

export function dbToGain(db: number) { return Math.pow(10, db / 20); }
export function gainToDb(g: number) { return g <= 0.00001 ? -100 : 20 * Math.log10(g); }

export function fmtDb(g: number) {
  const d = gainToDb(g);
  return d <= -99 ? '-inf dB' : `${d >= 0 ? '+' : ''}${d.toFixed(1)} dB`;
}
export function fmtPan(p: number) {
  if (Math.abs(p) < 0.005) return 'Centrado';
  return `${Math.round(Math.abs(p) * 100)}% ${p < 0 ? 'izq.' : 'der.'}`;
}

/** Copia profunda; acepta borradores de immer (structuredClone falla con un Proxy de immer). */
export function deepClone<T>(v: T): T { return structuredClone(isDraft(v) ? (current(v as any) as T) : v); }

export function debounce<T extends (...a: any[]) => void>(fn: T, ms: number) {
  let t: any;
  return (...a: Parameters<T>) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function base64FromArrayBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}
export function arrayBufferFromBase64(b64: string): ArrayBuffer {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
}
