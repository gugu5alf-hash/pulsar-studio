import type { Channel, MixerTrack, Pattern, Project, SamplerParams, SynthParams, Step, PlaylistTrack } from './types';
import { PPQ } from './types';
import { pickColor, uid } from '../util/misc';
import { builtinId } from '../audio/samples';

export const DEFAULT_SAMPLER: SamplerParams = { root: 60, attack: 0, release: 0.05, reverse: false, startOffset: 0, pitch: 0, cut: false };

export const DEFAULT_SYNTH: SynthParams = {
  osc: [
    { wave: 'sawtooth', coarse: 0, fine: -6, level: 0.6 },
    { wave: 'sawtooth', coarse: 0, fine: 6, level: 0.6 },
    { wave: 'square', coarse: -12, fine: 0, level: 0.3 },
  ],
  attack: 0.005, decay: 0.25, sustain: 0.6, release: 0.25,
  cutoff: 4000, resonance: 1, filterEnv: 0.3, glide: 0,
};

export interface SynthPreset { name: string; params: SynthParams }

export const SYNTH_PRESETS: SynthPreset[] = [
  { name: 'Init Saw', params: DEFAULT_SYNTH },
  { name: 'Soft Pad', params: { osc: [{ wave: 'sawtooth', coarse: 0, fine: -9, level: 0.5 }, { wave: 'sawtooth', coarse: 0, fine: 9, level: 0.5 }, { wave: 'triangle', coarse: 12, fine: 0, level: 0.3 }], attack: 0.6, decay: 1, sustain: 0.8, release: 1.4, cutoff: 1800, resonance: 0.7, filterEnv: 0.2, glide: 0 } },
  { name: 'Pluck Lead', params: { osc: [{ wave: 'square', coarse: 0, fine: 0, level: 0.5 }, { wave: 'sawtooth', coarse: 12, fine: 4, level: 0.3 }, { wave: 'sine', coarse: -12, fine: 0, level: 0.3 }], attack: 0.002, decay: 0.22, sustain: 0.05, release: 0.2, cutoff: 1500, resonance: 4, filterEnv: 0.8, glide: 0 } },
  { name: 'Sub Bass', params: { osc: [{ wave: 'sine', coarse: -12, fine: 0, level: 0.9 }, { wave: 'triangle', coarse: -12, fine: 0, level: 0.3 }, { wave: 'square', coarse: 0, fine: 0, level: 0 }], attack: 0.003, decay: 0.3, sustain: 0.9, release: 0.12, cutoff: 900, resonance: 0.7, filterEnv: 0.1, glide: 0 } },
  { name: 'Reese Bass', params: { osc: [{ wave: 'sawtooth', coarse: -12, fine: -15, level: 0.6 }, { wave: 'sawtooth', coarse: -12, fine: 15, level: 0.6 }, { wave: 'sine', coarse: -24, fine: 0, level: 0.5 }], attack: 0.005, decay: 0.4, sustain: 0.8, release: 0.2, cutoff: 700, resonance: 2, filterEnv: 0.3, glide: 0.04 } },
  { name: 'Bright Keys', params: { osc: [{ wave: 'triangle', coarse: 0, fine: 0, level: 0.7 }, { wave: 'square', coarse: 12, fine: 3, level: 0.15 }, { wave: 'sine', coarse: 0, fine: 0, level: 0.4 }], attack: 0.002, decay: 0.8, sustain: 0.3, release: 0.5, cutoff: 5000, resonance: 0.8, filterEnv: 0.4, glide: 0 } },
  { name: 'Square Lead', params: { osc: [{ wave: 'square', coarse: 0, fine: -4, level: 0.5 }, { wave: 'square', coarse: 0, fine: 4, level: 0.5 }, { wave: 'sawtooth', coarse: 12, fine: 0, level: 0.2 }], attack: 0.01, decay: 0.3, sustain: 0.7, release: 0.2, cutoff: 3500, resonance: 2, filterEnv: 0.3, glide: 0.06 } },
  { name: 'Chip Arp', params: { osc: [{ wave: 'square', coarse: 0, fine: 0, level: 0.6 }, { wave: 'square', coarse: 12, fine: 0, level: 0.2 }, { wave: 'triangle', coarse: -12, fine: 0, level: 0 }], attack: 0.001, decay: 0.12, sustain: 0.3, release: 0.05, cutoff: 9000, resonance: 0.5, filterEnv: 0, glide: 0 } },
];

export const emptySteps = (n: number): Step[] => Array.from({ length: n }, () => ({ on: false, vel: 0.78 }));

export function makeChannel(i: number, kind: 'sampler' | 'synth' | 'multi', name: string, opts: Partial<Channel> = {}): Channel {
  return {
    id: uid('ch'), name, kind, color: pickColor(i), vol: 0.78, pan: 0, mute: false,
    mixerTrack: 0, sampler: { ...DEFAULT_SAMPLER }, synth: structuredClone(DEFAULT_SYNTH), ...opts,
  };
}

export function makeMixerTrack(id: number): MixerTrack {
  return {
    id, name: id === 0 ? 'Master' : `Insert ${id}`, color: id === 0 ? '#8a9399' : pickColor(id + 3),
    vol: 0.8, pan: 0, gain: 1, mute: false, solo: false, routes: id === 0 ? [] : [0], fx: Array(8).fill(null),
  };
}

export function makePattern(i: number, len = 16): Pattern {
  return { id: uid('pat'), name: `Pattern ${i + 1}`, color: pickColor(i * 3 + 1), length: len, steps: {}, notes: {} };
}

export function makeTracks(n: number): PlaylistTrack[] {
  return Array.from({ length: n }, (_, i) => ({ name: `Track ${i + 1}`, mute: false, color: '#5a6470', height: 1, mixer: 0 }));
}

// Proyecto inicial: un kit básico listo para programar (vacío de notas).
export function newProject(): Project {
  const kit: [string, string, number][] = [
    ['Kick', 'kick_deep', 1], ['Clap', 'clap_1', 2], ['Hat', 'hat_closed', 3], ['Snare', 'snare_tight', 4],
  ];
  const channels = kit.map(([name, key, mt], i) => makeChannel(i, 'sampler', name, { sampleId: builtinId(key), mixerTrack: mt }));
  const pat = makePattern(0);
  for (const ch of channels) pat.steps[ch.id] = emptySteps(pat.length);
  const mixer = Array.from({ length: 17 }, (_, i) => makeMixerTrack(i));
  kit.forEach(([name], i) => (mixer[i + 1].name = name));
  return {
    version: 2, midiMap: [], tempo: [], sigs: [], plugins: [], name: 'Sin título', bpm: 130, timeSig: [4, 4], swing: 0, masterVol: 0.8,
    channels, patterns: [pat], currentPattern: pat.id,
    tracks: makeTracks(16), clips: [], automations: [], markers: [], mixer,
    samples: kit.map(([, key]) => ({ id: builtinId(key), name: key, source: 'builtin' as const, key })),
    loop: { enabled: false, start: 0, end: PPQ * 16 },
  };
}
