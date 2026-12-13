// Reglas de reproducción compartidas por el motor en vivo y el render offline:
// dado un tramo [from, to) de ticks y el instante de audio en que empieza, dispara notas,
// clips de audio (con time-stretch) y automatización usando el mapa de tempo.
import type { Project } from '../state/types';
import { PPQ } from '../state/types';
import type { GraphLike } from './graph';
import { activeAutomations, patternModeEvents, songEvents, type SeqEvent } from './sequence';
import { autoValueAt, resolveTarget, valOf } from './params';
import type { Timeline } from './tempo';
import { bpmAt } from './tempo';
import { stretchedSource, effectiveStretch } from './stretch';

export interface ChunkCtx {
  graph: GraphLike;
  p: Project;
  mode: 'pattern' | 'song';
  tl: Timeline;
  from: number;
  to: number;
  time: number; // instante de audio que corresponde a `from`
  includeOngoing: boolean;
  smoothAutomation: boolean; // en vivo: rampas entre bloques; offline también
  /** En vivo: recibe cada voz de nota programada, para poder cortarla si la nota se edita o se borra antes de terminar. */
  onNote?: (ev: Extract<SeqEvent, { type: 'note' }>, voice: ReturnType<GraphLike['noteOn']>, when: number, durSec: number | null) => void;
}

export function chunkEvents(c: ChunkCtx): SeqEvent[] {
  return c.mode === 'pattern'
    ? patternModeEvents(c.p, c.p.currentPattern, c.from, c.to, new Set())
    : songEvents(c.p, c.from, c.to, new Set(), c.includeOngoing);
}

/** Instante de audio de un tick dentro del tramo. */
export const timeOf = (c: ChunkCtx, tick: number) => c.time + (c.tl.sec(tick) - c.tl.sec(c.from));

export function fireChunk(c: ChunkCtx) {
  const { graph, p, tl } = c;
  for (const ev of chunkEvents(c)) {
    const when = timeOf(c, ev.tick);
    if (ev.type === 'note') {
      const ch = p.channels.find((x) => x.id === ev.channelId);
      if (!ch || ch.mute) continue;
      const dur = ev.len == null ? null : tl.sec(ev.tick + ev.len) - tl.sec(ev.tick);
      const v = graph.noteOn(ch, ev.key, ev.vel, when, dur);
      c.onNote?.(ev, v, when, dur);
    } else if (ev.type === 'bend') {
      graph.pitchBend(ev.channelId, ev.v, when);
    } else {
      const clip = p.clips.find((x) => x.id === ev.clipId);
      if (!clip) continue;
      const mixer = p.tracks[ev.track]?.mixer ?? 0;
      // posición dentro del contenido del clip, en segundos de la línea de tiempo del clip
      const clipOffsetSec = (clip.offset * 60) / (PPQ * bpmAt(p, clip.start));
      const localSec = tl.sec(ev.tick) - tl.sec(clip.start);
      const contentSec = clipOffsetSec + localSec;
      const durSec = tl.sec(clip.start + clip.length) - tl.sec(ev.tick);
      const src = stretchedSource(ev.sampleId, effectiveStretch(clip, p));
      // src.rate: velocidad de reproducción del buffer (resample); src.id: buffer (original o estirado)
      graph.playSample(src.id, when, contentSec * src.rate, durSec, mixer, 1, src.rate);
    }
  }
  if (c.mode === 'song') automateChunk(c);
}

const DISCRETE = [':decay', ':size', ':drive', ':mode', ':time', ':slope', ':pingpong'];

export function automateChunk(c: ChunkCtx) {
  const { p, from, to } = c;
  for (const a of activeAutomations(p, from, to)) {
    const info = resolveTarget(p, a.target);
    if (!info) continue;
    const s = Math.max(from, a.clipStart), e = Math.min(to, a.end);
    const v0 = valOf(info.spec, autoValueAt(a.points, s - a.clipStart + a.offset));
    const v1 = valOf(info.spec, autoValueAt(a.points, e - a.clipStart + a.offset));
    const t0 = timeOf(c, s), t1 = timeOf(c, e);
    const discrete = !!info.spec.options || DISCRETE.some((d) => a.target.endsWith(d));
    c.graph.applyTarget(a.target, v0, t0);
    if (!discrete && c.smoothAutomation && t1 > t0) c.graph.applyTarget(a.target, v1, t1, true);
  }
}
