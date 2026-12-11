// Formato interno de instrumentos multisample de Pulsar Studio.
// Las bibliotecas SFZ y SF2 se convierten a este formato al importarlas; el motor Web Audio (graph.ts) y el
// motor nativo (Engine.h, MultiVoice) reproducen exactamente las mismas zonas.

export interface InstZone {
  /** Ruta del archivo de audio relativa a la carpeta del instrumento (o id de sample ya cargado). */
  sample: string;
  lokey: number; hikey: number; lovel: number; hivel: number;
  root: number;          // nota MIDI en la que el sample suena sin transponer
  tune?: number;         // cents
  keyTrack?: number;     // cents por semitono (100 = normal, 0 = sin afinar con la tecla)
  gain?: number;         // lineal
  pan?: number;          // -1..1
  loopStart?: number; loopEnd?: number; // frames del archivo; sin bucle si faltan
  loopSustain?: boolean; // el bucle se abandona al soltar (loop_sustain)
  offset?: number;       // frames
  end?: number;          // último frame a reproducir (0/undefined = fin del archivo)
  a?: number; h?: number; d?: number; s?: number; r?: number; // envolvente (s), sostén 0..1
  group?: number; offBy?: number; // grupos de corte
  oneShot?: boolean;
  seqLength?: number; seqPosition?: number; // alternancia (round robin)
  cutoff?: number; reso?: number; // filtro paso bajo por voz (Hz; resonancia en dB como BiquadFilterNode)
  // envolvente del filtro (cents sobre cutoff): retardo/ataque/mantenimiento/caída/reposo/liberación, como fileg_* (SFZ)
  // o la envolvente de modulación con modEnvToFilterFc (SF2)
  fegDepth?: number; fegDelay?: number; fegA?: number; fegH?: number; fegD?: number; fegS?: number; fegR?: number;
  cutVel?: number; // cents de cutoff entre velocity 0 y velocity máxima (el cutoff indicado es el de velocity máxima)
  cutKey?: number; // cents de cutoff por tecla MIDI (el cutoff indicado es el de la tecla 0)
  fegVel?: number; // cents que se suman a fegDepth multiplicados por la velocity (0..1)
}

export interface InstrumentDef {
  format: 'pulsar-instrument';
  version: 1;
  id: string;
  name: string;
  category: string;      // Pianos, Guitarras, Bajos, Cuerdas, Vientos, Sintes…
  author?: string;
  license?: string;      // identificador SPDX o texto corto (p. ej. CC0-1.0, CC-BY-3.0)
  source?: string;       // procedencia (URL / biblioteca original)
  notes?: string;
  vel2gain?: number;     // 0..1: cuánto baja el volumen con velocity baja (1 = curva cuadrática completa)
  zones: InstZone[];
}

/** Entrada del catálogo de una biblioteca (index.json). */
export interface LibraryEntry { id: string; name: string; category: string; license: string; author?: string; path: string; zones: number; bytes?: number }

export const noteNames = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
/** Convierte 60, "60", "c4", "C#4", "db4" en número MIDI (C4 = 60, convención SFZ). */
export function parseKey(v: string | number | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return v;
  const s = v.trim().toLowerCase();
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  const m = /^([a-g])([#b]?)(-?\d+)$/.exec(s);
  if (!m) return undefined;
  let n = noteNames.indexOf(m[1]);
  if (m[2] === '#') n += 1; else if (m[2] === 'b') n -= 1;
  return n + (parseInt(m[3], 10) + 1) * 12;
}
