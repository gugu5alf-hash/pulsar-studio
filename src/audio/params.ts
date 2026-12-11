// Parámetros automatizables. Un "target" es una cadena:
//   master.vol | ch:<id>:vol | ch:<id>:pan | ch:<id>:cutoff | ch:<id>:bend | mx:<n>:vol | mx:<n>:pan | fx:<n>:<slot>:<key> | fx:<n>:<slot>:mix
//   pl:<pluginInstanceId>:<índice de parámetro>  (plugins nativos, sólo escritorio)
import type { Project } from '../state/types';
import { FX_DEFS, fromNorm, toNorm, type ParamSpec } from './fxdefs';

export interface TargetInfo { label: string; spec: ParamSpec; learnOnly?: boolean; get(p: Project): number; set(p: Project, v: number): void }

const VOL: ParamSpec = { key: 'vol', label: 'Volume', min: 0, max: 1.25, def: 0.78 };
const PAN: ParamSpec = { key: 'pan', label: 'Pan', min: -1, max: 1, def: 0 };
// parámetros del sintetizador que se leen al disparar cada nota (asignables por MIDI, no automatizables por clip)
const SYNTH_SPECS: Record<string, ParamSpec> = {
  attack: { key: 'attack', label: 'Attack', min: 0.001, max: 4, def: 0.005, log: true },
  decay: { key: 'decay', label: 'Decay', min: 0.005, max: 4, def: 0.25, log: true },
  sustain: { key: 'sustain', label: 'Sustain', min: 0, max: 1, def: 0.6 },
  release: { key: 'release', label: 'Release', min: 0.01, max: 6, def: 0.25, log: true },
  resonance: { key: 'resonance', label: 'Resonance', min: 0.1, max: 20, def: 1, log: true },
  filterEnv: { key: 'filterEnv', label: 'Filter env', min: 0, max: 1, def: 0.3 },
  glide: { key: 'glide', label: 'Glide', min: 0, max: 0.5, def: 0 },
};
const CUT: ParamSpec = { key: 'cutoff', label: 'Cutoff', min: 40, max: 18000, def: 4000, log: true, unit: 'Hz' };

export function resolveTarget(p: Project, target: string): TargetInfo | null {
  const parts = target.split(':');
  if (target === 'master.vol') {
    return { label: 'Master Volume', spec: VOL, get: (q) => q.masterVol, set: (q, v) => { q.masterVol = v; } };
  }
  if (parts[0] === 'ch') {
    const ch = p.channels.find((c) => c.id === parts[1]);
    if (!ch) return null;
    const id = parts[1];
    const find = (q: Project) => q.channels.find((c) => c.id === id)!;
    if (parts[2] === 'vol') return { label: `${ch.name} - Volume`, spec: VOL, get: (q) => find(q).vol, set: (q, v) => { find(q).vol = v; } };
    if (parts[2] === 'pan') return { label: `${ch.name} - Pan`, spec: PAN, get: (q) => find(q).pan, set: (q, v) => { find(q).pan = v; } };
    if (parts[2] === 's' && SYNTH_SPECS[parts[3]]) {
      const k = parts[3] as keyof typeof SYNTH_SPECS; const spec = SYNTH_SPECS[k];
      return { label: `${ch.name} - ${spec.label}`, spec, learnOnly: true, get: (q) => (find(q).synth as any)[k], set: (q, v) => { (find(q).synth as any)[k] = v; } };
    }
    if (parts[2] === 'smp' && parts[3] === 'pitch') return { label: `${ch.name} - Pitch`, spec: { key: 'pitch', label: 'Pitch', min: -24, max: 24, def: 0 }, learnOnly: true, get: (q) => find(q).sampler.pitch, set: (q, v) => { find(q).sampler.pitch = v; } };
    if (parts[2] === 'bend') return { label: `${ch.name} - Pitch bend`, spec: { key: 'bend', label: 'Pitch bend', min: -1, max: 1, def: 0 }, get: (q) => find(q).bend ?? 0, set: (q, v) => { find(q).bend = v; } };
    if (parts[2] === 'cutoff') return { label: `${ch.name} - Cutoff`, spec: CUT, get: (q) => find(q).synth.cutoff, set: (q, v) => { find(q).synth.cutoff = v; } };
  }
  if (parts[0] === 'mx') {
    const n = +parts[1];
    const mt = p.mixer[n];
    if (!mt) return null;
    if (parts[2] === 'vol') return { label: `${mt.name} - Volume`, spec: VOL, get: (q) => q.mixer[n].vol, set: (q, v) => { q.mixer[n].vol = v; } };
    if (parts[2] === 'pan') return { label: `${mt.name} - Pan`, spec: PAN, get: (q) => q.mixer[n].pan, set: (q, v) => { q.mixer[n].pan = v; } };
  }
  if (parts[0] === 'pl') {
    // parámetro de un plugin nativo: valor normalizado 0..1 tal como lo entiende el plugin
    const ref = parts[1], idx = +parts[2];
    const pi = p.plugins.find((x) => x.id === ref);
    if (!pi) return null;
    const pname = pi.params?.find((x) => x.index === idx)?.name ?? `Param ${idx}`;
    const find = (q: Project) => q.plugins.find((x) => x.id === ref);
    return { label: `${pi.name} - ${pname}`, spec: { key: String(idx), label: pname, min: 0, max: 1, def: 0 }, get: (q) => find(q)?.values?.[idx] ?? 0, set: (q, v) => { const x = find(q); if (x) { x.values ??= {}; x.values[idx] = v; } } };
  }
  if (parts[0] === 'fx') {
    const n = +parts[1], s = +parts[2], key = parts[3];
    const slot = p.mixer[n]?.fx[s];
    if (!slot) return null;
    const def = FX_DEFS[slot.type];
    if (key === 'mix') return { label: `${p.mixer[n].name} ${def.short} - Mix`, spec: { key: 'mix', label: 'Mix', min: 0, max: 1, def: 1 }, get: (q) => q.mixer[n].fx[s]?.mix ?? 0, set: (q, v) => { const f = q.mixer[n].fx[s]; if (f) f.mix = v; } };
    const spec = def.params.find((x) => x.key === key);
    if (!spec) return null;
    return { label: `${p.mixer[n].name} ${def.short} - ${spec.label}`, spec, get: (q) => q.mixer[n].fx[s]?.params[key] ?? spec.def, set: (q, v) => { const f = q.mixer[n].fx[s]; if (f) f.params[key] = v; } };
  }
  return null;
}

export const normOf = (spec: ParamSpec, v: number) => Math.min(1, Math.max(0, toNorm(spec, v)));
export const valOf = (spec: ParamSpec, n: number) => fromNorm(spec, n);

/** Valor (normalizado) de una curva de automatización en el tick relativo t. */
export function autoValueAt(points: { t: number; v: number }[], t: number): number {
  if (!points.length) return 0.5;
  if (t <= points[0].t) return points[0].v;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (t <= b.t) return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
  }
  return points[points.length - 1].v;
}
