import type { FxType } from '../state/types';

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  def: number;
  unit?: string;
  log?: boolean; // escala logarítmica en el knob
  step?: number;
  options?: string[]; // parámetro discreto
}

export interface FxDef { type: FxType; name: string; short: string; params: ParamSpec[] }

export const FX_DEFS: Record<FxType, FxDef> = {
  plugin: { type: 'plugin', name: 'Plugin nativo', short: 'VST', params: [] },
  eq: {
    type: 'eq', name: 'Parametric EQ 3', short: 'EQ',
    params: [
      { key: 'lowGain', label: 'Low', min: -18, max: 18, def: 0, unit: 'dB' },
      { key: 'lowFreq', label: 'Low Hz', min: 30, max: 1000, def: 120, unit: 'Hz', log: true },
      { key: 'midGain', label: 'Mid', min: -18, max: 18, def: 0, unit: 'dB' },
      { key: 'midFreq', label: 'Mid Hz', min: 150, max: 8000, def: 1000, unit: 'Hz', log: true },
      { key: 'midQ', label: 'Mid Q', min: 0.2, max: 10, def: 1, log: true },
      { key: 'highGain', label: 'High', min: -18, max: 18, def: 0, unit: 'dB' },
      { key: 'highFreq', label: 'High Hz', min: 1500, max: 18000, def: 6000, unit: 'Hz', log: true },
    ],
  },
  reverb: {
    type: 'reverb', name: 'Hall Reverb', short: 'Reverb',
    params: [
      { key: 'decay', label: 'Decay', min: 0.2, max: 10, def: 2.2, unit: 's', log: true },
      { key: 'predelay', label: 'Pre-delay', min: 0, max: 0.2, def: 0.02, unit: 's' },
      { key: 'damp', label: 'Damping', min: 500, max: 18000, def: 7000, unit: 'Hz', log: true },
      { key: 'size', label: 'Size', min: 0.1, max: 1, def: 0.7 },
    ],
  },
  delay: {
    type: 'delay', name: 'Echo Delay', short: 'Delay',
    params: [
      { key: 'time', label: 'Time', min: 0, max: 7, def: 3, options: ['1/32', '1/16', '1/8T', '1/8', '1/8D', '1/4', '1/2', '1 bar'] },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.95, def: 0.4 },
      { key: 'tone', label: 'Tone', min: 500, max: 18000, def: 6000, unit: 'Hz', log: true },
      { key: 'pingpong', label: 'Ping-pong', min: 0, max: 1, def: 1, options: ['Off', 'On'] },
    ],
  },
  compressor: {
    type: 'compressor', name: 'Dyn Compressor', short: 'Comp',
    params: [
      { key: 'threshold', label: 'Threshold', min: -60, max: 0, def: -18, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, def: 4, log: true },
      { key: 'attack', label: 'Attack', min: 0.001, max: 0.5, def: 0.01, unit: 's', log: true },
      { key: 'release', label: 'Release', min: 0.01, max: 1, def: 0.2, unit: 's', log: true },
      { key: 'knee', label: 'Knee', min: 0, max: 40, def: 6, unit: 'dB' },
      { key: 'makeup', label: 'Makeup', min: 0, max: 24, def: 4, unit: 'dB' },
    ],
  },
  distortion: {
    type: 'distortion', name: 'Drive Distortion', short: 'Dist',
    params: [
      { key: 'drive', label: 'Drive', min: 0, max: 1, def: 0.4 },
      { key: 'mode', label: 'Mode', min: 0, max: 2, def: 0, options: ['Soft', 'Hard', 'Fold'] },
      { key: 'tone', label: 'Tone', min: 500, max: 18000, def: 9000, unit: 'Hz', log: true },
      { key: 'output', label: 'Output', min: -24, max: 6, def: -4, unit: 'dB' },
    ],
  },
  filter: {
    type: 'filter', name: 'Sweep Filter', short: 'Filter',
    params: [
      { key: 'mode', label: 'Mode', min: 0, max: 3, def: 0, options: ['Low-pass', 'High-pass', 'Band-pass', 'Notch'] },
      { key: 'cutoff', label: 'Cutoff', min: 20, max: 20000, def: 2000, unit: 'Hz', log: true },
      { key: 'q', label: 'Reso', min: 0.1, max: 20, def: 1, log: true },
      { key: 'slope', label: 'Slope', min: 0, max: 1, def: 0, options: ['12 dB', '24 dB'] },
    ],
  },
};

export const FX_TYPES: FxType[] = ['eq', 'reverb', 'delay', 'compressor', 'distortion', 'filter'];

export function defaultFxParams(type: FxType): Record<string, number> {
  const o: Record<string, number> = {};
  for (const p of FX_DEFS[type].params) o[p.key] = p.def;
  return o;
}

// Conversión valor <-> posición normalizada 0..1 (para knobs y automatización)
export function toNorm(spec: { min: number; max: number; log?: boolean }, v: number) {
  if (spec.log) return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  return (v - spec.min) / (spec.max - spec.min);
}
export function fromNorm(spec: { min: number; max: number; log?: boolean; options?: string[] }, n: number) {
  n = Math.min(1, Math.max(0, n));
  let v = spec.log ? spec.min * Math.pow(spec.max / spec.min, n) : spec.min + n * (spec.max - spec.min);
  if (spec.options) v = Math.round(v);
  return v;
}

export function fmtParam(spec: ParamSpec, v: number): string {
  if (spec.options) return spec.options[Math.round(v)] ?? String(v);
  if (spec.unit === 'Hz') return v >= 1000 ? `${(v / 1000).toFixed(2)} kHz` : `${Math.round(v)} Hz`;
  if (spec.unit === 's') return v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`;
  if (spec.unit === 'dB') return `${v.toFixed(1)} dB`;
  return v.toFixed(2);
}
