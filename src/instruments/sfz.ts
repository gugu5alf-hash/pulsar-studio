// Importador SFZ → formato interno (InstrumentDef).
// Soporta: <control>/<global>/<master>/<group>/<region>, #define/#include, default_path, rangos de tecla y
// velocity, pitch_keycenter/key, tune/transpose/pitch_keytrack, volume/amplitude/pan, bucles (loop_mode,
// loop_start/loop_end), offset/end, envolvente ampeg_*, group/off_by, round robin (seq_* y lorand/hirand),
// conmutadores de articulación (sw_last/sw_default: se toma la articulación por defecto) y condiciones locc/hicc
// evaluadas con los valores iniciales de los CC (set_cc/set_hdcc), igual que los modificadores _onccN de volume, amplitude, pan, tune, offset y ampeg_*.
// No se reproducen: regiones de release (trigger=release), legato, LFO y cambios de CC en tiempo real (se avisa).
import type { InstrumentDef, InstZone } from './types';
import { parseKey } from './types';

export interface SfzReadFn { (path: string): Promise<string | null> }
export interface SfzResult { def: InstrumentDef; warnings: string[]; samples: string[] }

const join = (a: string, b: string) => {
  const parts = (a ? a.split('/') : []).concat(b.split('/'));
  const out: string[] = [];
  for (const p of parts) { if (p === '' || p === '.') { if (out.length === 0 && p === '') out.push(''); continue; } if (p === '..') { if (out.length && out[out.length - 1] !== '..' && out[out.length - 1] !== '') out.pop(); else out.push('..'); } else out.push(p); }
  return out.join('/');
};
const dirOf = (p: string) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };

async function preprocess(path: string, read: SfzReadFn, defs: Map<string, string>, depth: number, warnings: string[], baseDir: string): Promise<string> {
  const raw = await read(path);
  if (raw == null) { warnings.push(`No se encontró ${path}`); return ''; }
  let text = raw.replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out: string[] = [];
  for (let line of text.split('\n')) {
    const c = line.indexOf('//'); if (c >= 0) line = line.slice(0, c);
    const def = /^\s*#define\s+(\$\w+)\s+(.*?)\s*$/.exec(line);
    if (def) { defs.set(def[1], def[2]); continue; }
    line = substitute(line, defs);
    const inc = /^\s*#include\s+"([^"]+)"/.exec(line);
    if (inc) {
      if (depth > 16) { warnings.push('#include demasiado anidado'); continue; }
      out.push(await preprocess(join(baseDir, inc[1].replace(/\\/g, '/')), read, defs, depth + 1, warnings, baseDir));
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}
function substitute(line: string, defs: Map<string, string>) {
  if (!line.includes('$')) return line;
  const keys = [...defs.keys()].sort((a, b) => b.length - a.length);
  for (const k of keys) if (line.includes(k)) line = line.split(k).join(defs.get(k)!);
  return line;
}

type Ops = Record<string, string>;
interface RawRegion { ops: Ops; control: Ops }

function tokenize(text: string): { header: string; ops: Ops }[] {
  const res: { header: string; ops: Ops }[] = [];
  const re = /<(\w+)>/g;
  let m: RegExpExecArray | null; let last = 0; let cur: { header: string; ops: Ops } | null = null;
  const flush = (body: string) => { if (!cur) return; parseOps(body, cur.ops); };
  while ((m = re.exec(text))) { flush(text.slice(last, m.index)); cur = { header: m[1].toLowerCase(), ops: {} }; res.push(cur); last = re.lastIndex; }
  flush(text.slice(last));
  return res;
}
function parseOps(body: string, ops: Ops) {
  // opcode=valor; el valor llega hasta el siguiente "opcode=" (los nombres de archivo pueden tener espacios)
  for (const line of body.split('\n')) {
    const re = /([A-Za-z0-9_]+)=/g; const marks: { k: string; s: number; v: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) {
      if (m.index > 0 && !/\s/.test(line[m.index - 1])) continue;
      marks.push({ k: m[1].toLowerCase(), s: m.index, v: re.lastIndex });
    }
    for (let i = 0; i < marks.length; i++) {
      const end = i + 1 < marks.length ? marks[i + 1].s : line.length;
      ops[marks[i].k] = line.slice(marks[i].v, end).trim();
    }
  }
}

export async function parseSfz(path: string, read: SfzReadFn, opts: { id?: string; name?: string; category?: string } = {}): Promise<SfzResult> {
  const warnings: string[] = [];
  const base = dirOf(path);
  const text = await preprocess(path, read, new Map(), 0, warnings, base);
  const sections = tokenize(text);
  let control: Ops = {}, global: Ops = {}, master: Ops = {}, group: Ops = {};
  const regions: RawRegion[] = [];
  for (const s of sections) {
    if (s.header === 'control') { control = { ...control, ...s.ops }; global = {}; master = {}; group = {}; }
    else if (s.header === 'global') { global = s.ops; master = {}; group = {}; }
    else if (s.header === 'master') { master = s.ops; group = {}; }
    else if (s.header === 'group') group = s.ops;
    else if (s.header === 'region') regions.push({ ops: { ...global, ...master, ...group, ...s.ops }, control: { ...control } });
  }
  // valores iniciales de los CC
  const ccInit = (ctl: Ops, ops: Ops) => {
    const cc = new Map<number, number>();
    for (const src of [ctl, ops]) for (const [k, v] of Object.entries(src)) {
      let m = /^set_cc(\d+)$/.exec(k); if (m) cc.set(+m[1], +v);
      m = /^set_hdcc(\d+)$/.exec(k); if (m) cc.set(+m[1], +v * 127);
    }
    return cc;
  };
  // articulación por defecto (conmutadores de teclas)
  let swDefault: number | undefined;
  for (const r of regions) { const d = parseKey(r.ops.sw_default); if (d !== undefined) { swDefault = d; break; } }
  if (swDefault === undefined) {
    const sws = regions.map((r) => parseKey(r.ops.sw_last)).filter((x): x is number => x !== undefined);
    if (sws.length) swDefault = Math.min(...sws);
  }
  const skipped = { release: 0, legato: 0, cc: 0, sw: 0, gen: 0 };
  const zones: InstZone[] = [];
  const samples = new Set<string>();
  const velTracks: number[] = [];
  for (const r of regions) {
    const o = r.ops;
    const trig = (o.trigger ?? 'attack').toLowerCase();
    if (trig === 'release' || trig === 'release_key') { skipped.release++; continue; }
    if (trig === 'legato') { skipped.legato++; continue; }
    if (o.sw_last !== undefined && parseKey(o.sw_last) !== swDefault) { skipped.sw++; continue; }
    if (o.sw_down !== undefined || o.sw_up !== undefined || o.sw_previous !== undefined) { skipped.sw++; continue; }
    const cc = ccInit(r.control, {});
    let ccOk = true;
    for (const [k, v] of Object.entries(o)) {
      const lo = /^locc(\d+)$/.exec(k), hi = /^hicc(\d+)$/.exec(k);
      if (lo && (cc.get(+lo[1]) ?? 0) < +v) ccOk = false;
      if (hi && (cc.get(+hi[1]) ?? 0) > +v) ccOk = false;
      if (/^on_(lo|hi)cc\d+$/.test(k)) ccOk = false;
    }
    if (!ccOk) { skipped.cc++; continue; }
    const smp = o.sample;
    if (!smp) continue;
    if (smp.startsWith('*')) { skipped.gen++; continue; }
    const rel = join(base, (r.control.default_path ?? '').replace(/\\/g, '/') + smp.replace(/\\/g, '/'));
    const key = parseKey(o.key);
    const lokey = parseKey(o.lokey) ?? key ?? 0, hikey = parseKey(o.hikey) ?? key ?? 127;
    const root = parseKey(o.pitch_keycenter) ?? key ?? 60;
    // valor de un opcode más sus modificadores _onccN / _ccN evaluados con el valor inicial de cada CC
    const num = (name: string, def: number) => {
      let v = o[name] !== undefined ? +o[name] : def;
      const re = new RegExp('^' + name + '_on?cc(\\d+)$');
      for (const [k, x] of Object.entries(o)) { const m = re.exec(k); if (m) v += +x * (cc.get(+m[1]) ?? 0) / 127; }
      return v;
    };
    const vol = num('volume', 0);
    let amp = o.amplitude !== undefined ? +o.amplitude / 100 : 1;
    for (const [k, x] of Object.entries(o)) { const m = /^amplitude_on?cc(\d+)$/.exec(k); if (m) amp *= (+x / 100) * (cc.get(+m[1]) ?? 0) / 127; }
    const mode = (o.loop_mode ?? o.loopmode ?? '').toLowerCase();
    const ls = o.loop_start ?? o.loopstart, le = o.loop_end ?? o.loopend;
    const z: InstZone = {
      sample: rel, lokey, hikey, lovel: +(o.lovel ?? 1), hivel: +(o.hivel ?? 127), root,
      tune: num('tune', 0) + 100 * +(o.transpose ?? 0), keyTrack: o.pitch_keytrack !== undefined ? +o.pitch_keytrack : 100,
      gain: Math.pow(10, vol / 20) * amp, pan: Math.max(-1, Math.min(1, num('pan', 0) / 100)),
      offset: Math.round(num('offset', 0)), end: o.end !== undefined ? +o.end : undefined,
      a: num('ampeg_attack', 0), h: num('ampeg_hold', 0), d: num('ampeg_decay', 0), s: Math.max(0, Math.min(1, num('ampeg_sustain', 100) / 100)), r: Math.max(0.001, num('ampeg_release', 0.001)),
      group: +(o.group ?? 0) || undefined, offBy: +(o.off_by ?? 0) || undefined,
      oneShot: mode === 'one_shot' || undefined,
    };
    if ((mode === 'loop_continuous' || mode === 'loop_sustain') && ls !== undefined && le !== undefined) { z.loopStart = +ls; z.loopEnd = +le; if (mode === 'loop_sustain') z.loopSustain = true; }
    else if ((mode === 'loop_continuous' || mode === 'loop_sustain') && ls === undefined) { z.loopStart = -1; z.loopEnd = -1; if (mode === 'loop_sustain') z.loopSustain = true; } // bucle del archivo (se lee al cargar)
    const ft = (o.fil_type ?? (o.cutoff ? 'lpf_2p' : '')).toLowerCase();
    if (o.cutoff && ft.startsWith('lpf')) {
      // en SFZ el cutoff es el de velocity 0 y fil_veltrack los cents que se suman a velocity máxima
      const vt = num('fil_veltrack', 0);
      z.cutoff = num('cutoff', 0) * Math.pow(2, vt / 1200); z.reso = num('resonance', 0); if (vt) z.cutVel = vt;
      const depth = num('fileg_depth', 0);
      if (depth) {
        z.fegDepth = depth; z.fegDelay = num('fileg_delay', 0); z.fegA = num('fileg_attack', 0); z.fegH = num('fileg_hold', 0);
        z.fegD = num('fileg_decay', 0); z.fegS = Math.max(0, Math.min(1, num('fileg_sustain', 0) / 100)); z.fegR = Math.max(0.001, num('fileg_release', 0.001));
      }
    }
    if (o.seq_length) { z.seqLength = +o.seq_length; z.seqPosition = +(o.seq_position ?? 1); }
    if (o.lorand !== undefined || o.hirand !== undefined) (z as any)._rand = +(o.lorand ?? 0);
    velTracks.push(o.amp_veltrack !== undefined ? +o.amp_veltrack : 100);
    zones.push(z); samples.add(rel);
  }
  // lorand/hirand → alternancia determinista entre las regiones que comparten rango
  const groups = new Map<string, InstZone[]>();
  for (const z of zones) if ((z as any)._rand !== undefined) { const k = `${z.lokey}-${z.hikey}-${z.lovel}-${z.hivel}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(z); }
  for (const g of groups.values()) { g.sort((a, b) => (a as any)._rand - (b as any)._rand); g.forEach((z, i) => { z.seqLength = g.length; z.seqPosition = i + 1; }); }
  for (const z of zones) delete (z as any)._rand;
  if (skipped.release) warnings.push(`${skipped.release} regiones de release (ruido al soltar) no se reproducen`);
  if (skipped.legato) warnings.push(`${skipped.legato} regiones de legato no se reproducen`);
  if (skipped.sw) warnings.push(`articulaciones con conmutador de teclas: se usa la de por defecto (${skipped.sw} regiones de otras articulaciones omitidas)`);
  if (skipped.cc) warnings.push(`${skipped.cc} regiones que dependen de controladores MIDI omitidas`);
  if (skipped.gen) warnings.push(`${skipped.gen} regiones de oscilador interno (*sine…) omitidas`);
  const vt = velTracks.length ? velTracks.sort((a, b) => a - b)[velTracks.length >> 1] : 100;
  const fileName = path.split('/').pop()!.replace(/\.sfz$/i, '');
  return {
    def: { format: 'pulsar-instrument', version: 1, id: opts.id ?? fileName.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: opts.name ?? fileName, category: opts.category ?? 'Importados', vel2gain: Math.max(0, Math.min(1, vt / 100)), zones },
    warnings, samples: [...samples],
  };
}
