// Convierte el proyecto en eventos musicales dentro de un rango de ticks.
// Es la única fuente de verdad del "qué suena cuándo" (tiempo real y exportación).
import { STEP_TICKS, barTicks, type Pattern, type Project } from '../state/types';
import { barLenAt, barStartTick, snapToMeter } from './tempo';

export type SeqEvent =
  | { type: 'note'; tick: number; channelId: string; key: number; vel: number; len: number | null; offsetTicks?: number; patId?: string; noteId?: string; local?: number; clipId?: string }
  | { type: 'audio'; tick: number; sampleId: string; offsetTicks: number; len: number; track: number; clipId: string }
  | { type: 'bend'; tick: number; channelId: string; v: number };

/** Valor del carril de pitch bend en el tick t (lineal entre puntos; antes del primero y después del último, constante). */
export function bendAt(pts: { t: number; v: number }[], t: number): number {
  if (!pts.length) return 0;
  if (t <= pts[0].t) return pts[0].v;
  for (let i = 1; i < pts.length; i++) if (t <= pts[i].t) { const a = pts[i - 1], b = pts[i]; return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t); }
  return pts[pts.length - 1].v;
}
const BEND_STEP = 2; // ticks entre valores al recorrer una rampa del carril

/** Pitch bend de un patrón en [from,to) de su tiempo propio: el valor al empezar el tramo, los cambios dentro (cada 2
 *  ticks en las rampas) y, si el tramo llega al final del patrón, la vuelta al bend propio del canal. */
function patternBendLocal(p: Project, pat: Pattern, from: number, to: number, base: number, L: number, out: SeqEvent[], mutedCh: Set<string>) {
  if (!pat.bend) return;
  for (const ch of p.channels) {
    const pts = pat.bend[ch.id];
    if (!pts?.length || mutedCh.has(ch.id)) continue;
    let last = bendAt(pts, from);
    out.push({ type: 'bend', tick: base + from, channelId: ch.id, v: last });
    for (let t = Math.ceil((from + 1) / BEND_STEP) * BEND_STEP; t < to; t += BEND_STEP) {
      const v = bendAt(pts, t);
      if (Math.abs(v - last) > 5e-4) { out.push({ type: 'bend', tick: base + t, channelId: ch.id, v }); last = v; }
    }
    if (to >= L) out.push({ type: 'bend', tick: base + L, channelId: ch.id, v: ch.bend ?? 0 });
  }
}

export function patternLength(p: Project, pat: Pattern): number {
  let end = pat.length * STEP_TICKS;
  const bar = barTicks(p);
  for (const notes of Object.values(pat.notes)) for (const n of notes) end = Math.max(end, n.start + n.len);
  // redondear a compases completos si las notas sobrepasan la longitud de steps
  if (end > pat.length * STEP_TICKS) end = Math.ceil(end / bar) * bar;
  return Math.max(STEP_TICKS, end);
}

export function songLength(p: Project): number {
  let end = 0;
  for (const c of p.clips) end = Math.max(end, c.start + c.length);
  return Math.max(barStartTick(p, 1), snapToMeter(p, end + barLenAt(p, end) - 1, 'bar', false));
}

const swingOffset = (stepIndex: number, swing: number) => (stepIndex % 2 === 1 ? swing * STEP_TICKS * 0.5 : 0);

/** Eventos de un patrón en el rango [from,to) del tiempo propio del patrón (sin repetir). */
function patternEventsLocal(p: Project, pat: Pattern, from: number, to: number, base: number, out: SeqEvent[], mutedCh: Set<string>) {
  for (const ch of p.channels) {
    if (mutedCh.has(ch.id)) continue;
    const steps = pat.steps[ch.id];
    if (steps) {
      for (let i = 0; i < Math.min(steps.length, pat.length); i++) {
        const s = steps[i];
        if (!s.on) continue;
        const t = i * STEP_TICKS + swingOffset(i, p.swing);
        if (t >= from && t < to) out.push({ type: 'note', tick: base + t, channelId: ch.id, key: ch.sampler.root, vel: s.vel, len: ch.kind === 'synth' || ch.kind === 'multi' ? STEP_TICKS : null, patId: pat.id, noteId: 'step:' + i, local: t });
      }
    }
    const notes = pat.notes[ch.id];
    if (notes) for (const n of notes) if (n.start >= from && n.start < to) out.push({ type: 'note', tick: base + n.start, channelId: ch.id, key: n.key, vel: n.vel, len: n.len, patId: pat.id, noteId: n.id, local: n.start });
  }
}
function patternEventsWithBend(p: Project, pat: Pattern, from: number, to: number, base: number, out: SeqEvent[], mutedCh: Set<string>) {
  patternBendLocal(p, pat, from, to, base, patternLength(p, pat), out, mutedCh);
  patternEventsLocal(p, pat, from, to, base, out, mutedCh);
}

/** Modo patrón: el patrón actual en bucle. */
export function patternModeEvents(p: Project, patId: string, from: number, to: number, mutedCh: Set<string>): SeqEvent[] {
  const pat = p.patterns.find((x) => x.id === patId);
  const out: SeqEvent[] = [];
  if (!pat) return out;
  patternEventsWithBend(p, pat, from, to, 0, out, mutedCh);
  return out;
}

/** Modo canción: clips del playlist. includeOngoing: incluir clips de audio que ya sonaban en `from`. */
export function songEvents(p: Project, from: number, to: number, mutedCh: Set<string>, includeOngoing = false): SeqEvent[] {
  const out: SeqEvent[] = [];
  for (const c of p.clips) {
    if (c.muted || p.tracks[c.track]?.mute) continue;
    const cEnd = c.start + c.length;
    if (cEnd <= from || c.start >= to) continue;
    if (c.kind === 'pattern') {
      const pat = p.patterns.find((x) => x.id === c.patternId);
      if (!pat) continue;
      const L = patternLength(p, pat);
      const a = Math.max(from, c.start), b = Math.min(to, cEnd);
      // tiempo de contenido = t - c.start + c.offset ; el patrón se repite cada L
      let k = Math.floor((a - c.start + c.offset) / L);
      for (;;) {
        const loopBase = c.start - c.offset + k * L; // tick absoluto donde empieza esta repetición
        if (loopBase >= b) break;
        const lf = Math.max(0, a - loopBase), lt = Math.min(L, b - loopBase);
        if (lt > lf) { const n0 = out.length; patternEventsWithBend(p, pat, lf, lt, loopBase, out, mutedCh); for (let i = n0; i < out.length; i++) (out[i] as { clipId?: string }).clipId = c.id; }
        k++;
      }
      // clip que termina a mitad del patrón: el canal vuelve a su bend propio
      if (pat.bend && cEnd > from && cEnd <= to && (cEnd - c.start + c.offset) % L !== 0)
        for (const ch of p.channels) if (pat.bend[ch.id]?.length) out.push({ type: 'bend', tick: cEnd, channelId: ch.id, v: ch.bend ?? 0, clipId: c.id } as SeqEvent);
    } else if (c.kind === 'audio' && c.sampleId) {
      if (c.start >= from && c.start < to) out.push({ type: 'audio', tick: c.start, sampleId: c.sampleId, offsetTicks: c.offset, len: c.length, track: c.track, clipId: c.id });
      else if (includeOngoing && c.start < from && cEnd > from) out.push({ type: 'audio', tick: from, sampleId: c.sampleId, offsetTicks: c.offset + (from - c.start), len: cEnd - from, track: c.track, clipId: c.id });
    }
  }
  return out;
}

/** Automatizaciones activas: [target, clipStart, clipOffset, points] para el rango. */
export function activeAutomations(p: Project, from: number, to: number) {
  const res: { target: string; clipStart: number; offset: number; points: { t: number; v: number }[]; end: number }[] = [];
  for (const c of p.clips) {
    if (c.kind !== 'automation' || c.muted || p.tracks[c.track]?.mute) continue;
    if (c.start + c.length <= from || c.start >= to) continue;
    const a = p.automations.find((x) => x.id === c.autoId);
    if (!a) continue;
    res.push({ target: a.target, clipStart: c.start, offset: c.offset, points: a.points, end: c.start + c.length });
  }
  return res;
}

export function automationTargetsInSong(p: Project): Set<string> {
  const s = new Set<string>();
  for (const c of p.clips) if (c.kind === 'automation') { const a = p.automations.find((x) => x.id === c.autoId); if (a) s.add(a.target); }
  return s;
}
