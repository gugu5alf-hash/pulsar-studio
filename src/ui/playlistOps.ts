import { PPQ } from '../state/types';
import { proj, mutate, setState, openWindow } from '../state/store';
import { getSample } from '../audio/samples';
import { ensureSampleRef } from '../project/io';
import { firstFreeTrack } from '../state/actions';
import { uid } from '../util/misc';
import { engine } from '../audio/engine';
import { tickAfterSeconds } from '../audio/tempo';
import type { Project } from '../state/types';

export function sampleTicks(sampleId: string, bpm: number) {
  const s = getSample(sampleId);
  if (!s) return PPQ * 4;
  return Math.max(PPQ / 4, Math.round(s.buffer.duration * (bpm / 60) * PPQ));
}

/** Longitud en ticks de un sample colocado en `start`, siguiendo el mapa de tempo. */
export function sampleTicksAt(sampleId: string, p: Pick<Project, 'bpm' | 'tempo'>, start: number, ratio = 1) {
  const s = getSample(sampleId);
  if (!s) return PPQ * 4;
  if (!p.tempo?.length && ratio === 1) return sampleTicks(sampleId, p.bpm);
  return Math.max(PPQ / 4, Math.round(tickAfterSeconds(p, start, s.buffer.duration * ratio) - start));
}

/** Coloca un clip de audio en el playlist (en la posición dada o en el cabezal). */
export function placeAudioClip(sampleId: string, name: string, tick?: number, track?: number) {
  const p = proj();
  const start = tick ?? Math.floor(engine.getPosition());
  const len = sampleTicksAt(sampleId, p, start);
  const tr = track ?? firstFreeTrack(p, start, start + len, 0);
  const id = uid('clip');
  mutate('Añadir clip de audio', (d) => {
    ensureSampleRef(d, sampleId, name);
    d.clips.push({ id, kind: 'audio', track: tr, start, length: len, offset: 0, sampleId });
  });
  setState({ clipSource: { kind: 'audio', id: sampleId }, selClips: [id], mode: 'song' });
  openWindow('playlist');
}
