import type { FxType } from './types';
import { defaultFxParams } from '../audio/fxdefs';

export interface FxPreset { name: string; type: FxType; mix: number; params: Record<string, number> }

const P = (name: string, type: FxType, mix: number, over: Record<string, number>): FxPreset => ({ name, type, mix, params: { ...defaultFxParams(type), ...over } });

export const FX_PRESETS: FxPreset[] = [
  P('Reverb · Large Hall', 'reverb', 0.35, { decay: 4.5, size: 0.95, damp: 6000, predelay: 0.04 }),
  P('Reverb · Small Room', 'reverb', 0.22, { decay: 0.8, size: 0.35, damp: 9000, predelay: 0.005 }),
  P('Reverb · Plate Vocal', 'reverb', 0.28, { decay: 2.0, size: 0.6, damp: 11000, predelay: 0.03 }),
  P('Delay · 1/8 Ping-pong', 'delay', 0.3, { time: 3, feedback: 0.45, pingpong: 1, tone: 5000 }),
  P('Delay · 1/8 Dotted', 'delay', 0.28, { time: 4, feedback: 0.4, pingpong: 0, tone: 7000 }),
  P('Delay · Slapback', 'delay', 0.3, { time: 0, feedback: 0.1, pingpong: 0, tone: 9000 }),
  P('Comp · Drum Bus', 'compressor', 1, { threshold: -20, ratio: 4, attack: 0.01, release: 0.12, knee: 6, makeup: 5 }),
  P('Comp · Vocal Smooth', 'compressor', 1, { threshold: -24, ratio: 3, attack: 0.005, release: 0.25, knee: 12, makeup: 6 }),
  P('Comp · Master Glue', 'compressor', 1, { threshold: -10, ratio: 2, attack: 0.03, release: 0.2, knee: 10, makeup: 2 }),
  P('EQ · Bass Boost', 'eq', 1, { lowGain: 6, lowFreq: 90 }),
  P('EQ · Air & Presence', 'eq', 1, { highGain: 5, highFreq: 9000, midGain: 2, midFreq: 3000 }),
  P('EQ · Mud Cut', 'eq', 1, { midGain: -6, midFreq: 350, midQ: 1.4 }),
  P('Dist · Warm Saturation', 'distortion', 0.6, { drive: 0.25, mode: 0, tone: 12000, output: -2 }),
  P('Dist · Hard Clip', 'distortion', 1, { drive: 0.7, mode: 1, tone: 8000, output: -8 }),
  P('Dist · Wavefold', 'distortion', 0.7, { drive: 0.5, mode: 2, tone: 7000, output: -6 }),
  P('Filter · Lo-fi Low-pass', 'filter', 1, { mode: 0, cutoff: 1200, q: 1.5, slope: 1 }),
  P('Filter · Telephone', 'filter', 1, { mode: 2, cutoff: 1500, q: 2.5, slope: 1 }),
  P('Filter · High-pass Thin', 'filter', 1, { mode: 1, cutoff: 400, q: 0.8, slope: 0 }),
];
