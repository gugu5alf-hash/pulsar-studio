// Acciones de alto nivel compartidas por menús, atajos y paneles.
import { STEP_TICKS, barTicks, type Channel, type Project, type SynthParams, type NativePluginDesc, type PluginInstance } from './types';
import { currentPattern, getState, hint, mutate, openPlugin, openWindow, proj, setState, toast } from './store';
import { emptySteps, makeChannel, makeMixerTrack, makePattern, DEFAULT_SYNTH } from './defaults';
import { pickColor, uid } from '../util/misc';
import { patternLength, songLength } from '../audio/sequence';
import { resolveTarget, normOf } from '../audio/params';
import { ensureSampleRef } from '../project/io';
import { askText } from '../ui/dialog';

// ---------- Canales ----------
export function addChannel(kind: 'sampler' | 'synth' | 'multi', opts: { name?: string; sampleId?: string; synth?: SynthParams; instrumentId?: string } = {}): string {
  const p = proj();
  const name = opts.name ?? (kind === 'synth' ? 'Tri-Synth' : kind === 'multi' ? 'Instrumento' : 'Sampler');
  const ch = makeChannel(p.channels.length, kind, name, { sampleId: opts.sampleId, synth: structuredClone(opts.synth ?? DEFAULT_SYNTH), ...(kind === 'multi' ? { instrumentId: opts.instrumentId, instrumentName: name } : {}) });
  // asignar la primera pista libre del mixer
  const used = new Set(p.channels.map((c) => c.mixerTrack));
  const free = p.mixer.find((m) => m.id > 0 && !used.has(m.id));
  ch.mixerTrack = free ? free.id : 0;
  mutate(`Añadir canal ${name}`, (d) => {
    d.channels.push(ch);
    for (const pat of d.patterns) pat.steps[ch.id] = emptySteps(pat.length);
    if (opts.sampleId) ensureSampleRef(d, opts.sampleId, name);
    if (free) { const m = d.mixer.find((x) => x.id === free.id)!; if (/^Insert \d+$/.test(m.name)) m.name = name; }
  });
  setState({ selectedChannel: ch.id, pianoChannel: ch.id });
  return ch.id;
}

export function deleteChannels(ids: string[]) {
  if (!ids.length) return;
  mutate(ids.length > 1 ? `Eliminar ${ids.length} canales` : 'Eliminar canal', (d) => {
    d.channels = d.channels.filter((c) => !ids.includes(c.id));
    for (const pat of d.patterns) for (const id of ids) { delete pat.steps[id]; delete pat.notes[id]; if (pat.bend) delete pat.bend[id]; }
    const bad = new Set(d.automations.filter((a) => ids.some((id) => a.target.startsWith(`ch:${id}:`))).map((a) => a.id));
    d.automations = d.automations.filter((a) => !bad.has(a.id));
    d.clips = d.clips.filter((c) => !(c.kind === 'automation' && bad.has(c.autoId!)));
  });
  const p = proj();
  setState({ selectedChannel: p.channels[0]?.id ?? null, pianoChannel: p.channels[0]?.id ?? null, selectedChannels: [] });
}

export function cloneChannel(id: string) {
  const p = proj();
  const src = p.channels.find((c) => c.id === id);
  if (!src) return;
  const nid = uid('ch');
  mutate('Clonar canal', (d) => {
    const i = d.channels.findIndex((c) => c.id === id);
    d.channels.splice(i + 1, 0, { ...structuredClone(src), id: nid, name: src.name + ' #2' });
    for (const pat of d.patterns) {
      pat.steps[nid] = structuredClone(pat.steps[id] ?? emptySteps(pat.length));
      if (pat.notes[id]) pat.notes[nid] = pat.notes[id].map((n) => ({ ...n, id: uid('n') }));
      if (pat.bend?.[id]) pat.bend[nid] = structuredClone(pat.bend[id]);
    }
  });
  setState({ selectedChannel: nid });
}

export async function renameChannel(id: string) {
  const ch = proj().channels.find((c) => c.id === id);
  if (!ch) return;
  const name = await askText('Renombrar canal', ch.name);
  if (name) mutate('Renombrar canal', (d) => { d.channels.find((c) => c.id === id)!.name = name; });
}

export function moveChannel(id: string, dir: -1 | 1) {
  mutate('Mover canal', (d) => {
    const i = d.channels.findIndex((c) => c.id === id); const j = i + dir;
    if (i < 0 || j < 0 || j >= d.channels.length) return;
    [d.channels[i], d.channels[j]] = [d.channels[j], d.channels[i]];
  });
}

export function setChannelSample(id: string, sampleId: string, name: string) {
  mutate('Cargar sample', (d) => {
    const ch = d.channels.find((c) => c.id === id); if (!ch) return;
    ch.kind = 'sampler'; ch.sampleId = sampleId; ch.name = name;
    ensureSampleRef(d, sampleId, name);
  });
}

export function updateChannel(id: string, fn: (c: Channel) => void, label = 'Editar canal') {
  mutate(label, (d) => { const c = d.channels.find((x) => x.id === id); if (c) fn(c); });
}

// ---------- Patrones ----------
export function addPattern(): string {
  const p = proj();
  const pat = makePattern(p.patterns.length);
  for (const ch of p.channels) pat.steps[ch.id] = emptySteps(pat.length);
  mutate('Nuevo patrón', (d) => { d.patterns.push(pat); d.currentPattern = pat.id; });
  setState({ clipSource: { kind: 'pattern', id: pat.id } });
  return pat.id;
}

export function clonePattern(id = proj().currentPattern) {
  const src = proj().patterns.find((x) => x.id === id);
  if (!src) return;
  const nid = uid('pat');
  mutate('Clonar patrón', (d) => {
    const i = d.patterns.findIndex((x) => x.id === id);
    const c = structuredClone(src);
    c.id = nid; c.name = src.name + ' (copia)'; c.color = pickColor(d.patterns.length * 3 + 1);
    for (const k of Object.keys(c.notes)) c.notes[k] = c.notes[k].map((n) => ({ ...n, id: uid('n') }));
    d.patterns.splice(i + 1, 0, c);
    d.currentPattern = nid;
  });
  setState({ clipSource: { kind: 'pattern', id: nid } });
}

export function deletePattern(id = proj().currentPattern) {
  const p = proj();
  if (p.patterns.length <= 1) { toast('El proyecto necesita al menos un patrón'); return; }
  mutate('Eliminar patrón', (d) => {
    d.patterns = d.patterns.filter((x) => x.id !== id);
    d.clips = d.clips.filter((c) => c.patternId !== id);
    if (d.currentPattern === id) d.currentPattern = d.patterns[0].id;
  });
  setState({ clipSource: { kind: 'pattern', id: proj().currentPattern } });
}

export async function renamePattern(id = proj().currentPattern) {
  const pat = proj().patterns.find((x) => x.id === id);
  if (!pat) return;
  const name = await askText('Renombrar patrón', pat.name);
  if (name) mutate('Renombrar patrón', (d) => { d.patterns.find((x) => x.id === id)!.name = name; });
}

export function selectPattern(id: string) {
  if (proj().currentPattern === id) return;
  mutate('Seleccionar patrón', (d) => { d.currentPattern = id; });
  setState({ clipSource: { kind: 'pattern', id } });
}

export function stepPattern(dir: 1 | -1) {
  const p = proj();
  const i = p.patterns.findIndex((x) => x.id === p.currentPattern);
  const j = i + dir;
  if (j >= 0 && j < p.patterns.length) selectPattern(p.patterns[j].id);
  else if (j === p.patterns.length) addPattern();
}

export function setPatternLength(steps: number) {
  mutate('Longitud del patrón', (d) => {
    const pat = d.patterns.find((x) => x.id === d.currentPattern)!;
    pat.length = steps;
    for (const ch of d.channels) {
      const arr = pat.steps[ch.id] ?? [];
      while (arr.length < steps) arr.push({ on: false, vel: 0.78 });
      pat.steps[ch.id] = arr;
    }
  });
}

// ---------- Mixer ----------
export function addMixerTrack() {
  mutate('Añadir pista de mixer', (d) => { d.mixer.push(makeMixerTrack(d.mixer.length)); });
}

/** Cambia el enrutamiento de una pista (evitando ciclos). */
export function toggleRoute(from: number, to: number) {
  if (from === to || from === 0) return;
  const p = proj();
  const reaches = (a: number, b: number, seen = new Set<number>()): boolean => {
    if (a === b) return true; if (seen.has(a)) return false; seen.add(a);
    return (p.mixer[a]?.routes ?? []).some((r) => reaches(r, b, seen));
  };
  const has = p.mixer[from].routes.includes(to);
  if (!has && reaches(to, from)) { toast('Ese enrutamiento crearía un bucle de retroalimentación'); return; }
  mutate('Enrutar pista', (d) => {
    const r = d.mixer[from].routes;
    d.mixer[from].routes = has ? r.filter((x) => x !== to) : [...r, to];
  });
}

// ---------- Playlist ----------
export function firstFreeTrack(p: Project, start: number, end: number, prefer = 0): number {
  for (let t = prefer; t < p.tracks.length; t++) {
    if (!p.clips.some((c) => c.track === t && c.start < end && c.start + c.length > start)) return t;
  }
  return p.tracks.length - 1;
}

export function createAutomation(target: string) {
  const p = proj();
  const info = resolveTarget(p, target);
  if (!info) return;
  const len = Math.max(songLength(p), barTicks(p) * 4);
  const aid = uid('auto');
  const v = normOf(info.spec, info.get(p));
  const track = firstFreeTrack(p, 0, len, 0);
  mutate('Crear clip de automatización', (d) => {
    d.automations.push({ id: aid, name: info.label, target, color: '#c9a15b', points: [{ t: 0, v }, { t: len, v }] });
    d.clips.push({ id: uid('clip'), kind: 'automation', track, start: 0, length: len, offset: 0, autoId: aid });
    if (d.tracks[track].name.startsWith('Track ')) d.tracks[track].name = info.label;
  });
  setState({ clipSource: { kind: 'automation', id: aid }, mode: 'song' });
  openWindow('playlist');
  openPlugin(`auto:${aid}`);
  hint(`Automatización creada: ${info.label}`);
}

export function addPatternToPlaylist(patId: string, tick: number, track: number) {
  const p = proj();
  const pat = p.patterns.find((x) => x.id === patId);
  if (!pat) return;
  const len = patternLength(p, pat);
  mutate('Añadir clip de patrón', (d) => {
    d.clips.push({ id: uid('clip'), kind: 'pattern', track, start: tick, length: len, offset: 0, patternId: patId });
  });
}

export function quantizeTicks(t: number, grid: number) { return grid > 0 ? Math.round(t / grid) * grid : t; }

export function currentPatternId() { return currentPattern().id; }

export const STEP = STEP_TICKS;

export function toggleMode() {
  setState({ mode: getState().mode === 'pattern' ? 'song' : 'pattern' });
}

// ---------- Efectos ----------
import type { FxPreset } from './fxpresets';
import type { FxType } from './types';
import { defaultFxParams } from '../audio/fxdefs';

export function setFxSlot(track: number, slot: number, type: FxType | null, preset?: FxPreset) {
  mutate(type ? `Insertar efecto` : 'Quitar efecto', (d) => {
    d.mixer[track].fx[slot] = type ? { id: uid('fx'), type, enabled: true, mix: preset?.mix ?? (type === 'reverb' || type === 'delay' ? 0.3 : 1), params: preset ? { ...preset.params } : defaultFxParams(type) } : null;
  });
}

export function applyFxPreset(track: number, preset: FxPreset, slot?: number) {
  const mt = proj().mixer[track];
  if (!mt) return;
  const s = slot ?? mt.fx.findIndex((f) => !f);
  if (s < 0) { toast('No quedan slots de efectos libres en esta pista'); return; }
  setFxSlot(track, s, preset.type, preset);
  hint(`${preset.name} → ${mt.name}, slot ${s + 1}`);
}

// ---------------- Plugins nativos (VST3 / AU, sólo escritorio) ----------------

function newPluginInstance(desc: NativePluginDesc): PluginInstance {
  return { id: uid('plug'), pluginId: desc.id, name: desc.name, format: desc.format, kind: desc.isInstrument ? 'instrument' : 'effect', desc, values: {} };
}

/** Añade un instrumento nativo como canal del Channel Rack. */
export function addNativeInstrument(desc: NativePluginDesc): string {
  const p = proj();
  const pi = newPluginInstance(desc);
  const ch = makeChannel(p.channels.length, 'synth', desc.name, {});
  (ch as Channel).kind = 'plugin';
  (ch as Channel).pluginRef = pi.id;
  const used = new Set(p.channels.map((c) => c.mixerTrack));
  const free = p.mixer.find((m) => m.id > 0 && !used.has(m.id));
  ch.mixerTrack = free ? free.id : 0;
  mutate(`Añadir instrumento ${desc.name}`, (d) => {
    d.plugins.push(pi);
    d.channels.push(ch);
    for (const pat of d.patterns) pat.steps[ch.id] = emptySteps(pat.length);
    if (free) { const m = d.mixer.find((x) => x.id === free.id)!; if (/^Insert \d+$/.test(m.name)) m.name = desc.name; }
  });
  setState({ selectedChannel: ch.id, pianoChannel: ch.id });
  return ch.id;
}

/** Inserta un efecto nativo en una pista del mixer (primer slot libre o el indicado). */
export function insertNativeEffect(track: number, desc: NativePluginDesc, slot?: number) {
  const mt = proj().mixer.find((m) => m.id === track);
  if (!mt) return;
  const s = slot ?? mt.fx.findIndex((f) => !f);
  if (s < 0) { toast('No quedan slots de efectos libres en esta pista'); return; }
  const pi = newPluginInstance(desc);
  mutate(`Insertar ${desc.name}`, (d) => {
    d.plugins.push(pi);
    d.mixer.find((m) => m.id === track)!.fx[s] = { id: uid('fx'), type: 'plugin', enabled: true, mix: 1, params: {}, pluginRef: pi.id };
  });
  hint(`${desc.name} → ${mt.name}, slot ${s + 1}`);
  return pi.id;
}

/** Plugins del proyecto que siguen en uso (canales o slots del mixer). */
export function referencedPlugins(p: Project) {
  const refs = new Set<string>();
  p.channels.forEach((c) => { if (c.kind === 'plugin' && c.pluginRef) refs.add(c.pluginRef); });
  p.mixer.forEach((m) => m.fx.forEach((f) => { if (f?.type === 'plugin' && f.pluginRef) refs.add(f.pluginRef); }));
  return refs;
}
