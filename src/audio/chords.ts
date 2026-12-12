// Detector de acordes: nombre del acorde (cifrado americano) de las notas que suenan en vivo.
// Prueba cada nota como fundamental contra una tabla de acordes; gana la coincidencia exacta con la fundamental en el
// bajo; si la fundamental no es la nota más grave se escribe como inversión (C/E). En acordes de 4 notas o más se
// admite la quinta omitida (C7 sin quinta = C E A#).
import { NOTE_NAMES } from '../util/misc';

const SOLFEO = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

/** sufijo del cifrado, intervalos desde la fundamental, descripción */
const CHORDS: [string, number[], string][] = [
  ['', [0, 4, 7], 'mayor'],
  ['m', [0, 3, 7], 'menor'],
  ['dim', [0, 3, 6], 'disminuido'],
  ['aug', [0, 4, 8], 'aumentado'],
  ['sus2', [0, 2, 7], 'suspendido 2ª'],
  ['sus4', [0, 5, 7], 'suspendido 4ª'],
  ['5', [0, 7], 'quinta (power chord)'],
  ['6', [0, 4, 7, 9], 'sexta'],
  ['m6', [0, 3, 7, 9], 'menor sexta'],
  ['7', [0, 4, 7, 10], 'séptima (dominante)'],
  ['maj7', [0, 4, 7, 11], 'séptima mayor'],
  ['m7', [0, 3, 7, 10], 'menor séptima'],
  ['m(maj7)', [0, 3, 7, 11], 'menor con séptima mayor'],
  ['m7b5', [0, 3, 6, 10], 'semidisminuido'],
  ['dim7', [0, 3, 6, 9], 'séptima disminuida'],
  ['7sus4', [0, 5, 7, 10], 'séptima suspendido 4ª'],
  ['aug7', [0, 4, 8, 10], 'séptima aumentado'],
  ['maj7#5', [0, 4, 8, 11], 'séptima mayor aumentado'],
  ['add9', [0, 2, 4, 7], 'con novena añadida'],
  ['m(add9)', [0, 2, 3, 7], 'menor con novena añadida'],
  ['6/9', [0, 2, 4, 7, 9], 'sexta y novena'],
  ['m6/9', [0, 2, 3, 7, 9], 'menor sexta y novena'],
  ['9', [0, 2, 4, 7, 10], 'novena'],
  ['maj9', [0, 2, 4, 7, 11], 'novena mayor'],
  ['m9', [0, 2, 3, 7, 10], 'menor novena'],
  ['7b9', [0, 1, 4, 7, 10], 'séptima con 9ª menor'],
  ['7#9', [0, 3, 4, 7, 10], 'séptima con 9ª aumentada'],
  ['7#11', [0, 4, 6, 7, 10], 'séptima con 11ª aumentada'],
  ['maj7#11', [0, 4, 6, 7, 11], 'séptima mayor con 11ª aumentada'],
  ['11', [0, 2, 5, 7, 10], 'oncena'],
  ['m11', [0, 2, 3, 5, 7, 10], 'menor oncena'],
  ['13', [0, 2, 4, 7, 9, 10], 'trecena'],
  ['maj13', [0, 2, 4, 7, 9, 11], 'trecena mayor'],
  ['m13', [0, 2, 3, 7, 9, 10], 'menor trecena'],
];
const INTERVALS = ['unísono', '2ª menor', '2ª mayor', '3ª menor', '3ª mayor', '4ª justa', 'tritono', '5ª justa', '6ª menor', '6ª mayor', '7ª menor', '7ª mayor'];

const maskOf = (iv: number[]) => iv.reduce((m, i) => m | (1 << (i % 12)), 0);
// coincidencias: máscara de intervalos -> [sufijo, descripción, penalización]
const TABLE = new Map<number, [string, string, number][]>();
for (const [suf, iv, desc] of CHORDS) {
  const add = (m: number, pen: number) => { const l = TABLE.get(m) ?? []; l.push([suf, desc, pen]); TABLE.set(m, l); };
  add(maskOf(iv), 0);
  if (iv.length >= 4 && iv.includes(7)) add(maskOf(iv.filter((i) => i !== 7)), 1); // sin quinta
}

export interface ChordInfo {
  /** cifrado: «Am7», «C/E», «G5»; para una nota, su nombre; para dos, «C–E» */
  name: string;
  /** descripción en español: «La menor séptima», «3ª mayor» */
  desc: string;
  /** nombres de las notas de grave a agudo (sin repetir clases) */
  notes: string[];
}

/** Acorde de un conjunto de notas MIDI (null si no hay notas o no se reconoce ningún acorde). */
export function detectChord(keys: number[]): ChordInfo | null {
  if (!keys.length) return null;
  const sorted = [...keys].sort((a, b) => a - b);
  const bass = sorted[0] % 12;
  const pcs: number[] = []; for (const k of sorted) if (!pcs.includes(k % 12)) pcs.push(k % 12);
  const notes = pcs.map((p) => NOTE_NAMES[p]);
  if (pcs.length === 1) return { name: NOTE_NAMES[bass], desc: sorted.length > 1 ? `${SOLFEO[bass]} (octavas)` : SOLFEO[bass], notes };
  let best: { root: number; suf: string; desc: string; score: number } | null = null;
  for (const root of pcs) {
    const m = pcs.reduce((a, p) => a | (1 << ((p - root + 12) % 12)), 0);
    for (const [suf, desc, pen] of TABLE.get(m) ?? []) {
      const score = pen + (root === bass ? 0 : 2);
      if (!best || score < best.score) best = { root, suf, desc, score };
    }
  }
  if (best && pcs.length === 2 && best.root !== bass) best = null; // dos notas en cuarta (quinta invertida): intervalo
  if (!best) {
    if (pcs.length === 2) { const iv = (pcs[1] - pcs[0] + 12) % 12; return { name: `${notes[0]}–${notes[1]}`, desc: INTERVALS[iv], notes }; }
    return { name: '?', desc: 'acorde no reconocido', notes };
  }
  const slash = best.root !== bass ? `/${NOTE_NAMES[bass]}` : '';
  const desc = `${SOLFEO[best.root]} ${best.desc}${slash ? `, bajo en ${SOLFEO[bass]}` : ''}`;
  return { name: NOTE_NAMES[best.root] + best.suf + slash, desc, notes };
}
