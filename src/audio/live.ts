// Notas en vivo compartidas: el teclado del PC (QWERTY), el teclado en pantalla y el MIDI de hardware tocan el
// MISMO instrumento: el canal del teclado (pianoChannel, o el canal seleccionado). No hay un instrumento propio del
// teclado. Aquí se centralizan las notas sostenidas, el pedal de sustain, el pitch bend, la octava y la velocity
// del teclado, y la grabación en el Piano Roll (engine.recordNoteOn/Off).
import { create } from 'zustand';
import { getState } from '../state/store';
import { engine } from './engine';

export type LiveSource = 'qwerty' | 'mouse' | 'midi';

interface LiveState {
  /** teclas que suenan ahora (de cualquier fuente): velocity y si solo las mantiene el pedal */
  active: Record<number, { vel: number; sustained: boolean }>;
  octave: number;   // octava del teclado del PC (C5 = 60, como el Piano Roll)
  velocity: number; // velocity del teclado del PC y del ratón (si no se usa la altura del clic)
  sustain: boolean;
  bend: number;     // -1..1
}
export const useLive = create<LiveState>(() => ({ active: {}, octave: 5, velocity: 0.8, sustain: false, bend: 0 }));

interface Held { stop: () => void; sources: Set<LiveSource>; sustained: boolean; vel: number }
const notes = new Map<number, Held>();

const publish = () => {
  const active: LiveState['active'] = {};
  for (const [k, n] of notes) active[k] = { vel: n.vel, sustained: n.sustained };
  useLive.setState({ active });
};

/** Canal que tocan los teclados. */
export function liveTarget(): string | null {
  const s = getState();
  const id = s.pianoChannel ?? s.selectedChannel;
  if (id && s.project.channels.some((c) => c.id === id)) return id;
  return s.project.channels[0]?.id ?? null;
}

export function liveNoteOn(src: LiveSource, key: number, vel = useLive.getState().velocity) {
  if (key < 0 || key > 127) return;
  const ch = liveTarget();
  if (!ch) return;
  vel = Math.max(0.01, Math.min(1, vel));
  const prev = notes.get(key);
  if (prev && !prev.sustained && src !== 'midi') { prev.sources.add(src); return; } // la misma tecla desde otra fuente: no se repite
  if (prev) { prev.stop(); notes.delete(key); engine.recordNoteOff(key); } // nueva pulsación de una tecla sostenida
  const stop = engine.previewNote(ch, key, vel);
  // desde un controlador MIDI los samplers suenan como one-shot (pads de batería), como hasta ahora
  const kind = getState().project.channels.find((c) => c.id === ch)?.kind;
  notes.set(key, { stop: src === 'midi' && kind === 'sampler' ? () => {} : stop, sources: new Set([src]), sustained: false, vel });
  engine.recordNoteOn(key, vel);
  publish();
}

export function liveNoteOff(src: LiveSource, key: number) {
  const n = notes.get(key);
  if (!n || n.sustained) return;
  n.sources.delete(src);
  if (n.sources.size) return;
  engine.recordNoteOff(key); // la nota grabada dura lo que se mantiene la tecla
  if (useLive.getState().sustain) { n.sustained = true; publish(); return; }
  n.stop(); notes.delete(key);
  publish();
}

export function setLiveSustain(on: boolean) {
  if (useLive.getState().sustain === on) return;
  useLive.setState({ sustain: on });
  if (!on) {
    for (const [k, n] of [...notes]) if (n.sustained) { n.stop(); notes.delete(k); }
    publish();
  }
}

/** Suelta todo (pánico, cambio de proyecto). */
export function liveAllOff() {
  for (const [k, n] of [...notes]) { n.stop(); if (!n.sustained) engine.recordNoteOff(k); }
  notes.clear();
  useLive.setState({ sustain: false });
  publish();
}

/** Rueda de pitch bend (-1..1) del canal que tocan los teclados (instrumentos propios y plugins). */
export function livePitchBend(norm: number) {
  norm = Math.max(-1, Math.min(1, norm));
  useLive.setState({ bend: norm });
  const ch = liveTarget();
  if (!ch) return;
  engine.ensure();
  const g = engine.graph;
  if (!g) return;
  const t = engine.backend === 'native' ? 0 : engine.now();
  // si los teclados cambiaron de canal con la rueda movida (modo fijo), el canal anterior vuelve al centro
  if (bentChannel && bentChannel !== ch && getState().project.channels.some((c) => c.id === bentChannel)) g.pitchBend(bentChannel, 0, t);
  g.pitchBend(ch, norm, t);
  bentChannel = norm ? ch : null;
}
let bentChannel: string | null = null;

export function setLiveOctave(o: number) { useLive.setState({ octave: Math.max(0, Math.min(9, Math.round(o))) }); }
export function setLiveVelocity(v: number) { useLive.setState({ velocity: Math.max(0.01, Math.min(1, v)) }); }
