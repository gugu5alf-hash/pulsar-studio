// Arrastrar y soltar interno (Browser -> Channel Rack / Playlist / Mixer)
export type DragPayload =
  | { kind: 'sample'; id: string; name: string }
  | { kind: 'synth'; preset: number }
  | { kind: 'fxpreset'; index: number }
  | { kind: 'instrument'; ref: string; name: string };

export const DND_MIME = 'application/x-pulsar';
let current: DragPayload | null = null;

export function setDrag(e: React.DragEvent, p: DragPayload) {
  current = p;
  e.dataTransfer.setData(DND_MIME, JSON.stringify(p));
  e.dataTransfer.setData('text/plain', 'name' in p ? p.name : p.kind);
  e.dataTransfer.effectAllowed = 'copy';
}
export function getDrag(e: React.DragEvent): DragPayload | null {
  try { const s = e.dataTransfer.getData(DND_MIME); if (s) return JSON.parse(s); } catch { /* */ }
  return current;
}
export function endDrag() { current = null; }
export function hasFiles(e: React.DragEvent) { return Array.from(e.dataTransfer.types).includes('Files'); }
export function isInternal(e: React.DragEvent) { return Array.from(e.dataTransfer.types).includes(DND_MIME); }
