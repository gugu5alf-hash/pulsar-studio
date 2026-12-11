// Importador SoundFont 2 (.sf2) → formato interno.
// Lee los presets (phdr/pbag/pgen), instrumentos (inst/ibag/igen) y muestras (shdr + smpl/sm24); combina los
// generadores de preset (relativos) con los de instrumento como indica la especificación 2.04.
// Se convierten: rangos de tecla/velocity, muestra, bucles y modos, afinación (coarse/fine/scaleTuning,
// overridingRootKey, pitchCorrection), atenuación inicial, paneo, envolvente de volumen (DAHDSR) y exclusiveClass.
// No se convierten: envolvente/LFO de modulación, filtro, chorus/reverb send y moduladores (se avisa).
import type { InstrumentDef, InstZone } from './types';

export interface Sf2Sample { name: string; data: Float32Array; sampleRate: number; loopStart: number; loopEnd: number; originalPitch: number; pitchCorrection: number }
export interface Sf2Preset { index: number; name: string; bank: number; program: number }
export interface Sf2File { presets: Sf2Preset[]; info: Record<string, string>; build(presetIndex: number): { def: InstrumentDef; samples: Map<string, Sf2Sample>; warnings: string[] } }

interface Chunk { id: string; off: number; len: number }
function chunks(dv: DataView, off: number, end: number): Chunk[] {
  const out: Chunk[] = [];
  while (off + 8 <= end) {
    const id = String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
    const len = dv.getUint32(off + 4, true);
    out.push({ id, off: off + 8, len });
    off += 8 + len + (len & 1);
  }
  return out;
}
const str = (dv: DataView, off: number, n: number) => { let s = ''; for (let i = 0; i < n; i++) { const c = dv.getUint8(off + i); if (!c) break; s += String.fromCharCode(c); } return s.trim(); };

// índices de generadores
const G = { startAddrsOffset: 0, endAddrsOffset: 1, startloopAddrsOffset: 2, endloopAddrsOffset: 3, startAddrsCoarseOffset: 4, endAddrsCoarseOffset: 12,
  pan: 17, delayVolEnv: 33, attackVolEnv: 34, holdVolEnv: 35, decayVolEnv: 36, sustainVolEnv: 37, releaseVolEnv: 38, instrument: 41, keyRange: 43, velRange: 44,
  startloopAddrsCoarseOffset: 45, keynum: 46, velocity: 47, initialAttenuation: 48, endloopAddrsCoarseOffset: 50, coarseTune: 51, fineTune: 52, sampleID: 53,
  sampleModes: 54, scaleTuning: 56, exclusiveClass: 57, overridingRootKey: 58, initialFilterFc: 8, initialFilterQ: 9, modLfoToFilterFc: 10, modEnvToFilterFc: 11, delayModEnv: 25, attackModEnv: 26, holdModEnv: 27, decayModEnv: 28,
  sustainModEnv: 29, releaseModEnv: 30, keynumToModEnvHold: 31, keynumToModEnvDecay: 32, modEnvToPitch: 7, modLfoToPitch: 5, vibLfoToPitch: 6 } as const;
const DEFAULTS: Record<number, number> = { [G.delayVolEnv]: -12000, [G.attackVolEnv]: -12000, [G.holdVolEnv]: -12000, [G.decayVolEnv]: -12000, [G.releaseVolEnv]: -12000, [G.delayModEnv]: -12000, [G.attackModEnv]: -12000, [G.holdModEnv]: -12000, [G.decayModEnv]: -12000, [G.releaseModEnv]: -12000, [G.scaleTuning]: 100, [G.overridingRootKey]: -1, [G.keynum]: -1, [G.velocity]: -1, [G.initialFilterFc]: 13500 };
// generadores que no se suman entre preset e instrumento
const NON_ADDITIVE = new Set<number>([G.keyRange, G.velRange, G.sampleID, G.instrument, G.sampleModes, G.exclusiveClass, G.overridingRootKey, G.keynum, G.velocity,
  G.startAddrsOffset, G.endAddrsOffset, G.startloopAddrsOffset, G.endloopAddrsOffset, G.startAddrsCoarseOffset, G.endAddrsCoarseOffset, G.startloopAddrsCoarseOffset, G.endloopAddrsCoarseOffset]);

interface Mod { src: number; dst: number; amt: number; amtSrc: number; trans: number }
interface Zone { gens: Map<number, number>; mods: Mod[]; lo?: [number, number]; vel?: [number, number] }
// moduladores por defecto del estándar SoundFont 2.04 que afectan a lo que reproducimos (velocity → cutoff)
const DEFAULT_MODS: Mod[] = [{ src: 0x0102, dst: 8, amt: -2400, amtSrc: 0, trans: 0 }];
const sameMod = (a: Mod, b: Mod) => a.src === b.src && a.dst === b.dst && a.amtSrc === b.amtSrc;
/** Sustituye los moduladores idénticos (misma fuente, destino y fuente de cantidad) y añade el resto. */
const overrideMods = (base: Mod[], over: Mod[]) => [...base.filter((m) => !over.some((o) => sameMod(o, m))), ...over];
const tc2s = (tc: number) => Math.pow(2, tc / 1200);

export function parseSf2(buf: ArrayBuffer): Sf2File {
  const dv = new DataView(buf);
  if (str(dv, 0, 4) !== 'RIFF' || str(dv, 8, 4) !== 'sfbk') throw new Error('No es un archivo SoundFont 2 (RIFF sfbk)');
  const top = chunks(dv, 12, Math.min(buf.byteLength, 8 + dv.getUint32(4, true)));
  const list = (name: string) => { const c = top.find((x) => x.id === 'LIST' && str(dv, x.off, 4) === name); return c ? chunks(dv, c.off + 4, c.off + c.len) : []; };
  const info: Record<string, string> = {};
  for (const c of list('INFO')) if (c.id !== 'ifil' && c.id !== 'iver') info[c.id] = str(dv, c.off, c.len);
  const sdta = list('sdta'); const pdta = list('pdta');
  const smpl = sdta.find((c) => c.id === 'smpl'); const sm24 = sdta.find((c) => c.id === 'sm24');
  if (!smpl) throw new Error('SF2 sin datos de muestras (smpl)');
  const get = (id: string) => { const c = pdta.find((x) => x.id === id); if (!c) throw new Error(`SF2 incompleto: falta ${id}`); return c; };
  const phdr = get('phdr'), pbag = get('pbag'), pgen = get('pgen'), inst = get('inst'), ibag = get('ibag'), igen = get('igen'), shdr = get('shdr');
  const pmod = pdta.find((x) => x.id === 'pmod'), imod = pdta.find((x) => x.id === 'imod');

  const readMods = (c: Chunk | undefined, from: number, to: number) => {
    const out: Mod[] = [];
    if (!c) return out;
    for (let i = from; i < to && (i + 1) * 10 <= c.len; i++) { const o = c.off + i * 10; out.push({ src: dv.getUint16(o, true), dst: dv.getUint16(o + 2, true), amt: dv.getInt16(o + 4, true), amtSrc: dv.getUint16(o + 6, true), trans: dv.getUint16(o + 8, true) }); }
    return out;
  };
  const readGens = (c: Chunk, from: number, to: number) => {
    const z: Zone = { gens: new Map(), mods: [] };
    for (let i = from; i < to; i++) {
      const o = c.off + i * 4; const op = dv.getUint16(o, true);
      if (op === G.keyRange || op === G.velRange) { const lo = dv.getUint8(o + 2), hi = dv.getUint8(o + 3); if (op === G.keyRange) z.lo = [lo, hi]; else z.vel = [lo, hi]; }
      else z.gens.set(op, op === G.instrument || op === G.sampleID || op === G.sampleModes ? dv.getUint16(o + 2, true) : dv.getInt16(o + 2, true));
    }
    return z;
  };
  const zonesOf = (hdr: Chunk, hdrSize: number, bagIdxOff: number, bag: Chunk, gen: Chunk, mod: Chunk | undefined, idx: number, terminal: number) => {
    const b0 = dv.getUint16(hdr.off + idx * hdrSize + bagIdxOff, true), b1 = dv.getUint16(hdr.off + (idx + 1) * hdrSize + bagIdxOff, true);
    const zs: Zone[] = [];
    for (let b = b0; b < b1; b++) {
      const g0 = dv.getUint16(bag.off + b * 4, true), g1 = dv.getUint16(bag.off + (b + 1) * 4, true);
      const z = readGens(gen, g0, g1);
      z.mods = readMods(mod, dv.getUint16(bag.off + b * 4 + 2, true), dv.getUint16(bag.off + (b + 1) * 4 + 2, true));
      zs.push(z);
    }
    // zona global: la primera, si no termina en instrumento / sampleID
    let global: Zone | null = null;
    if (zs.length && !zs[0].gens.has(terminal)) global = zs.shift()!;
    return { global, zones: zs.filter((z) => z.gens.has(terminal)) };
  };

  const nPresets = phdr.len / 38 - 1;
  const presets: Sf2Preset[] = [];
  for (let i = 0; i < nPresets; i++) { const o = phdr.off + i * 38; presets.push({ index: i, name: str(dv, o, 20), program: dv.getUint16(o + 20, true), bank: dv.getUint16(o + 22, true) }); }
  presets.sort((a, b) => a.bank - b.bank || a.program - b.program);
  const nSamples = shdr.len / 46 - 1;
  const sampleHdr = (i: number) => { const o = shdr.off + i * 46; return { name: str(dv, o, 20), start: dv.getUint32(o + 20, true), end: dv.getUint32(o + 24, true), ls: dv.getUint32(o + 28, true), le: dv.getUint32(o + 32, true), sr: dv.getUint32(o + 36, true), pitch: dv.getUint8(o + 40), corr: dv.getInt8(o + 41), type: dv.getUint16(o + 44, true) }; };

  return {
    presets, info,
    build(presetIndex: number) {
      const warnings: string[] = [];
      const p = presets.find((x) => x.index === presetIndex);
      if (!p) throw new Error('preset inexistente');
      const pz = zonesOf(phdr, 38, 24, pbag, pgen, pmod, presetIndex, G.instrument);
      const zones: InstZone[] = [];
      const samples = new Map<string, Sf2Sample>();
      const unsupported = new Set<string>();
      for (const pzone of pz.zones) {
        const instIdx = pzone.gens.get(G.instrument)!;
        const iz = zonesOf(inst, 22, 20, ibag, igen, imod, instIdx, G.sampleID);
        for (const izone of iz.zones) {
          // valores efectivos
          const ig = new Map<number, number>([...(iz.global?.gens ?? new Map()), ...izone.gens]);
          const pg = new Map<number, number>([...(pz.global?.gens ?? new Map()), ...pzone.gens]);
          const val = (op: number) => { const base = ig.has(op) ? ig.get(op)! : DEFAULTS[op] ?? 0; return NON_ADDITIVE.has(op) ? base : base + (pg.get(op) ?? 0); };
          const inter = (a?: [number, number], b?: [number, number]) => { const x = a ?? [0, 127], y = b ?? [0, 127]; return [Math.max(x[0], y[0]), Math.min(x[1], y[1])] as [number, number]; };
          const kr = inter(inter(izone.lo ?? iz.global?.lo, pzone.lo ?? pz.global?.lo));
          const vr = inter(inter(izone.vel ?? iz.global?.vel, pzone.vel ?? pz.global?.vel));
          if (kr[0] > kr[1] || vr[0] > vr[1]) continue;
          const sid = ig.get(G.sampleID)!;
          if (sid >= nSamples) continue;
          const sh = sampleHdr(sid);
          if (sh.type & 0x8000) { unsupported.add('muestras en ROM'); continue; }
          const start = sh.start + val(G.startAddrsOffset) + 32768 * val(G.startAddrsCoarseOffset);
          const end = sh.end + val(G.endAddrsOffset) + 32768 * val(G.endAddrsCoarseOffset);
          const ls = sh.ls + val(G.startloopAddrsOffset) + 32768 * val(G.startloopAddrsCoarseOffset);
          const le = sh.le + val(G.endloopAddrsOffset) + 32768 * val(G.endloopAddrsCoarseOffset);
          if (end <= start || start < 0 || end * 2 > smpl.len) continue;
          const key = `s${sid}_${start}_${end}`;
          if (!samples.has(key)) {
            const n = end - start; const data = new Float32Array(n);
            for (let i = 0; i < n; i++) {
              let v = dv.getInt16(smpl.off + (start + i) * 2, true) * 256;
              if (sm24) v += dv.getUint8(sm24.off + start + i);
              data[i] = v / 8388608;
            }
            samples.set(key, { name: sh.name, data, sampleRate: sh.sr, loopStart: ls - start, loopEnd: le - start, originalPitch: sh.pitch, pitchCorrection: sh.corr });
          }
          const modes = val(G.sampleModes) & 3;
          const ork = val(G.overridingRootKey);
          const root = ork >= 0 ? ork : sh.pitch === 255 ? 60 : sh.pitch;
          const scale = val(G.scaleTuning);
          const atten = val(G.initialAttenuation) * 0.4; // cB, con el factor 0.4 de los sintetizadores EMU/FluidSynth
          const z: InstZone = {
            sample: key, lokey: kr[0], hikey: kr[1], lovel: vr[0], hivel: vr[1], root,
            tune: val(G.coarseTune) * 100 + val(G.fineTune) + sh.corr, keyTrack: scale,
            gain: Math.pow(10, -atten / 200), pan: Math.max(-1, Math.min(1, val(G.pan) / 500)),
            a: tc2s(val(G.attackVolEnv)), h: tc2s(val(G.holdVolEnv)), d: tc2s(val(G.decayVolEnv)),
            s: Math.pow(10, -Math.max(0, val(G.sustainVolEnv)) / 200), r: tc2s(val(G.releaseVolEnv)),
          };
          if (tc2s(val(G.delayVolEnv)) > 0.01) unsupported.add('retardo de envolvente');
          const exc = val(G.exclusiveClass); if (exc) { z.group = 1000 + exc; z.offBy = 1000 + exc; }
          if (modes === 1 || modes === 3) { z.loopStart = ls - start; z.loopEnd = le - start; if (modes === 3) z.loopSustain = true; }
          // moduladores: los del instrumento sustituyen a los por defecto; los del preset se suman
          const im = overrideMods(overrideMods(DEFAULT_MODS, iz.global?.mods ?? []), izone.mods);
          const pm = overrideMods(pz.global?.mods ?? [], pzone.mods);
          // cada destino como c0 + cv·velocity + ck·tecla (velocity y tecla de 0 a 1), solo fuentes lineales de nota
          const lin = { 8: { c0: 0, cv: 0, ck: 0 }, 11: { c0: 0, cv: 0, ck: 0 } } as Record<number, { c0: number; cv: number; ck: number }>;
          for (const m of [...im, ...pm]) {
            if (m.amt === 0) continue;
            if (m.dst !== 8 && m.dst !== 11) { if (m.dst !== 48 && m.dst !== 15 && m.dst !== 16) unsupported.add(`moduladores (destino ${m.dst})`); continue; } // 48: curva de velocity propia; 15/16: envíos de chorus/reverb
            const cc = (m.src & 0x80) !== 0, idx = m.src & 0x7f, neg = (m.src >> 8) & 1, bip = (m.src >> 9) & 1, type = m.src >> 10;
            if (cc || (idx !== 2 && idx !== 3) || bip || type !== 0 || m.amtSrc !== 0) { unsupported.add('moduladores por controlador o con curva'); continue; }
            const L = lin[m.dst];
            if (neg) L.c0 += m.amt;
            if (idx === 2) L.cv += neg ? -m.amt : m.amt; else L.ck += neg ? -m.amt : m.amt;
          }
          const fenv = val(G.modEnvToFilterFc) + lin[11].c0, fenvV = lin[11].cv;
          if (lin[11].ck) unsupported.add('profundidad de la envolvente de filtro según la tecla');
          if (val(G.initialFilterFc) < 13500 || fenv || fenvV || lin[8].cv || lin[8].ck || lin[8].c0) {
            // cutoff de velocity máxima y tecla 0; cutVel: cents entre velocity 0 y máxima; cutKey: cents por tecla
            z.cutoff = +(8.176 * Math.pow(2, (val(G.initialFilterFc) + lin[8].c0 + lin[8].cv) / 1200)).toFixed(2); z.reso = val(G.initialFilterQ) / 10;
            if (lin[8].cv) z.cutVel = lin[8].cv;
            if (lin[8].ck) z.cutKey = lin[8].ck / 127;
            if (fenv || fenvV) {
              z.fegDepth = fenv; if (fenvV) z.fegVel = fenvV; z.fegDelay = tc2s(val(G.delayModEnv)); z.fegA = tc2s(val(G.attackModEnv)); z.fegH = tc2s(val(G.holdModEnv));
              z.fegD = tc2s(val(G.decayModEnv)); z.fegS = Math.max(0, 1 - val(G.sustainModEnv) / 1000); z.fegR = tc2s(val(G.releaseModEnv));
              if (val(G.keynumToModEnvHold) || val(G.keynumToModEnvDecay)) unsupported.add('envolvente de filtro dependiente de la tecla');
            }
            if (val(G.modLfoToFilterFc)) unsupported.add('LFO sobre el filtro');
          }
          if (val(G.vibLfoToPitch) || val(G.modLfoToPitch)) unsupported.add('vibrato por LFO');
          zones.push(z);
        }
      }
      if (unsupported.size) warnings.push(`Partes del SF2 que no se reproducen: ${[...unsupported].join(', ')}`);
      const id = `${p.name}-${p.bank}-${p.program}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      return { def: { format: 'pulsar-instrument', version: 1, id, name: p.name, category: 'Importados', vel2gain: 1, zones }, samples, warnings };
    },
  };
}
