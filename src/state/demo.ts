// Proyecto de demostración construido con las mismas estructuras que crea el usuario.
import { PPQ, STEP_TICKS, type Project } from './types';
import { emptySteps, makeChannel, makeMixerTrack, makePattern, makeTracks, SYNTH_PRESETS } from './defaults';
import { builtinId } from '../audio/samples';
import { defaultFxParams } from '../audio/fxdefs';
import { uid } from '../util/misc';
import { FX_PRESETS } from './fxpresets';

export function demoProject(): Project {
  const bar = PPQ * 4;
  const drums: [string, string][] = [['Kick', 'kick_punch'], ['Clap', 'clap_1'], ['Hat', 'hat_closed'], ['Open Hat', 'hat_open'], ['Shaker', 'perc_shaker']];
  const channels = drums.map(([n, k], i) => makeChannel(i, 'sampler', n, { sampleId: builtinId(k), mixerTrack: i + 1 }));
  const preset = (n: string) => structuredClone(SYNTH_PRESETS.find((p) => p.name === n)!.params);
  const bass = makeChannel(5, 'synth', 'Reese Bass', { synth: preset('Reese Bass'), mixerTrack: 6, vol: 0.7 });
  const pad = makeChannel(6, 'synth', 'Soft Pad', { synth: preset('Soft Pad'), mixerTrack: 7, vol: 0.55 });
  const lead = makeChannel(7, 'synth', 'Pluck Lead', { synth: preset('Pluck Lead'), mixerTrack: 8, vol: 0.6 });
  channels.push(bass, pad, lead);

  const mk = (name: string, i: number) => { const p = makePattern(i); p.name = name; for (const c of channels) p.steps[c.id] = emptySteps(16); return p; };
  const beat = mk('Beat', 0), beatFull = mk('Beat Full', 1), bassP = mk('Bassline', 2), chords = mk('Chords', 3), melody = mk('Melody', 4);
  const on = (p: ReturnType<typeof mk>, ch: number, idx: number[], vel = 0.8) => idx.forEach((i) => (p.steps[channels[ch].id][i] = { on: true, vel }));
  on(beat, 0, [0, 4, 8, 12], 0.9); on(beat, 1, [4, 12]); on(beat, 2, [2, 6, 10, 14], 0.6);
  on(beatFull, 0, [0, 4, 8, 12, 14], 0.9); on(beatFull, 1, [4, 12]); on(beatFull, 2, [0, 2, 4, 6, 8, 10, 12, 14], 0.55); on(beatFull, 3, [2, 10], 0.5); on(beatFull, 4, [1, 3, 5, 7, 9, 11, 13, 15], 0.4);
  const n = (key: number, start: number, len: number, vel = 0.8) => ({ id: uid('n'), key, start, len, vel });
  // progresión Am - F - C - G (4 compases)
  const roots = [45, 41, 48, 43];
  bassP.notes[bass.id] = roots.flatMap((r, b) => [n(r, b * bar, STEP_TICKS * 3), n(r, b * bar + STEP_TICKS * 4, STEP_TICKS * 2), n(r + 12, b * bar + STEP_TICKS * 6, STEP_TICKS), n(r, b * bar + STEP_TICKS * 8, STEP_TICKS * 3), n(r + 7, b * bar + STEP_TICKS * 12, STEP_TICKS * 2), n(r, b * bar + STEP_TICKS * 14, STEP_TICKS * 2)]);
  const triads = [[57, 60, 64], [57, 60, 65], [55, 60, 64], [55, 59, 62]];
  chords.notes[pad.id] = triads.flatMap((t, b) => t.map((k) => n(k + 12, b * bar, bar - 6, 0.65)));
  const mel = [[76, 0, 2], [74, 2, 2], [72, 4, 4], [69, 10, 2], [72, 12, 4], [77, 16, 2], [76, 18, 2], [74, 20, 4], [72, 26, 2], [69, 28, 4], [72, 32, 2], [74, 34, 2], [76, 36, 6], [79, 44, 4], [74, 48, 2], [72, 50, 2], [71, 52, 6], [67, 60, 4]];
  melody.notes[lead.id] = mel.map(([k, s, l]) => n(k, s * STEP_TICKS, l * STEP_TICKS, 0.75));

  const mixer = Array.from({ length: 17 }, (_, i) => makeMixerTrack(i));
  channels.forEach((c, i) => (mixer[i + 1].name = c.name));
  const fx = (track: number, slot: number, presetName: string) => {
    const pr = FX_PRESETS.find((p) => p.name === presetName)!;
    mixer[track].fx[slot] = { id: uid('fx'), type: pr.type, enabled: true, mix: pr.mix, params: { ...pr.params } };
  };
  // Bus de batería (pista 10) con compresión: kick/clap/hats enrutados ahí
  mixer[10].name = 'Drum Bus';
  [1, 2, 3, 4, 5].forEach((i) => (mixer[i].routes = [10]));
  fx(10, 0, 'Comp · Drum Bus');
  fx(2, 0, 'Reverb · Small Room');
  fx(7, 0, 'Reverb · Large Hall');
  fx(8, 0, 'Delay · 1/8 Ping-pong');
  fx(8, 1, 'Reverb · Plate Vocal');
  mixer[6].fx[0] = { id: uid('fx'), type: 'filter', enabled: true, mix: 1, params: { ...defaultFxParams('filter'), cutoff: 600, q: 3 } };
  fx(0, 0, 'Comp · Master Glue');
  mixer[3].pan = -0.25; mixer[5].pan = 0.3; mixer[8].pan = 0.1;

  const tracks = makeTracks(16);
  ['Drums', 'Drums Full', 'Bass', 'Chords', 'Melody', 'Riser', 'Filter auto'].forEach((nm, i) => (tracks[i].name = nm));
  const clip = (kind: 'pattern', patternId: string, track: number, startBar: number, bars: number) => ({ id: uid('clip'), kind, track, start: startBar * bar, length: bars * bar, offset: 0, patternId });
  const clips: Project['clips'] = [
    clip('pattern', beat.id, 0, 0, 4), clip('pattern', beatFull.id, 1, 4, 8),
    clip('pattern', bassP.id, 2, 4, 8),
    clip('pattern', chords.id, 3, 0, 12),
    clip('pattern', melody.id, 4, 8, 4),
    { id: uid('clip'), kind: 'audio', track: 5, start: 2 * bar, length: 2 * bar, offset: 0, sampleId: builtinId('smp_riser') },
  ];
  // automatización: el filtro del bajo se abre en 8 compases
  const autoId = uid('auto');
  const automations = [{ id: autoId, name: 'Bass Filter Cutoff', target: 'fx:6:0:cutoff', color: '#c9a15b', points: [{ t: 0, v: 0.35 }, { t: 6 * bar, v: 0.75 }, { t: 8 * bar, v: 0.5 }] }];
  clips.push({ id: uid('clip'), kind: 'automation', track: 6, start: 4 * bar, length: 8 * bar, offset: 0, autoId });

  return {
    version: 2, midiMap: [], tempo: [], sigs: [], plugins: [], name: 'Demo · Night Drive', bpm: 122, timeSig: [4, 4], swing: 0.1, masterVol: 0.8,
    channels, patterns: [beat, beatFull, bassP, chords, melody], currentPattern: beat.id,
    tracks, clips, automations,
    markers: [{ id: uid('mk'), tick: 0, name: 'Intro' }, { id: uid('mk'), tick: 4 * bar, name: 'Drop' }, { id: uid('mk'), tick: 8 * bar, name: 'Melodía' }],
    mixer,
    samples: [...drums.map(([, k]) => ({ id: builtinId(k), name: k, source: 'builtin' as const, key: k })), { id: builtinId('smp_riser'), name: 'smp_riser', source: 'builtin' as const, key: 'smp_riser' }],
    loop: { enabled: false, start: 0, end: 4 * bar },
  };
}
