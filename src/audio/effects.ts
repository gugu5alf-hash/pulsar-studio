// Efectos de audio reales construidos con nodos de la Web Audio API.
// Funcionan igual en AudioContext (tiempo real) y OfflineAudioContext (exportación).
import type { FxSlot, FxType } from '../state/types';
import { dbToGain } from '../util/misc';

export interface FxInstance {
  type: FxType;
  input: GainNode;
  output: GainNode;
  setParam(key: string, v: number, time: number): void;
  setMix(mix: number, time: number): void;
  setTempo(bpm: number): void;
  dispose(): void;
}

// al inicio de un render (t = 0) el valor se fija directamente, igual que smooth() en graph.ts y rampP() en el motor nativo
const ramp = (p: AudioParam, v: number, t: number) => {
  p.cancelScheduledValues(t);
  if (t <= 0) { p.value = v; p.setValueAtTime(v, 0); } else p.setTargetAtTime(v, t, 0.012);
};

abstract class BaseFx implements FxInstance {
  abstract type: FxType;
  input: GainNode; output: GainNode; dry: GainNode; wet: GainNode;
  params: Record<string, number> = {};
  constructor(public ctx: BaseAudioContext) {
    this.input = ctx.createGain(); this.output = ctx.createGain();
    this.dry = ctx.createGain(); this.wet = ctx.createGain();
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);
  }
  setMix(mix: number, t: number) { ramp(this.dry.gain, 1 - mix, t); ramp(this.wet.gain, mix, t); }
  abstract setParam(key: string, v: number, t: number): void;
  setTempo(_bpm: number) { /* opcional */ }
  dispose() { try { this.input.disconnect(); this.output.disconnect(); } catch { /* */ } }
}

class EqFx extends BaseFx {
  type: FxType = 'eq';
  low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.low = ctx.createBiquadFilter(); this.low.type = 'lowshelf';
    this.mid = ctx.createBiquadFilter(); this.mid.type = 'peaking';
    this.high = ctx.createBiquadFilter(); this.high.type = 'highshelf';
    this.input.connect(this.low).connect(this.mid).connect(this.high).connect(this.wet);
  }
  setParam(k: string, v: number, t: number) {
    this.params[k] = v;
    const m: Record<string, AudioParam> = {
      lowGain: this.low.gain, lowFreq: this.low.frequency, midGain: this.mid.gain, midFreq: this.mid.frequency,
      midQ: this.mid.Q, highGain: this.high.gain, highFreq: this.high.frequency,
    };
    if (m[k]) ramp(m[k], v, t);
  }
}

export function makeImpulse(ctx: BaseAudioContext, decay: number, size: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.max(1, Math.floor(sr * Math.min(8, decay)));
  const buf = ctx.createBuffer(2, len, sr);
  const density = 0.3 + size * 0.7;
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let seed = 1234 + c * 999;
    for (let i = 0; i < len; i++) {
      seed = (seed * 16807) % 2147483647;
      const r = (seed / 2147483647) * 2 - 1;
      const t = i / sr;
      const env = Math.exp((-6.9 * t) / decay);
      // reflexiones tempranas dispersas al principio, cola densa después
      const early = t < 0.08 * size ? (Math.abs(r) > 1 - density * 0.3 ? 1 : 0.1) : 1;
      d[i] = r * env * early;
    }
    // fundido de entrada corto para evitar clics
    for (let i = 0; i < Math.min(64, len); i++) d[i] *= i / 64;
  }
  return buf;
}

class ReverbFx extends BaseFx {
  type: FxType = 'reverb';
  pre: DelayNode; conv: ConvolverNode; damp: BiquadFilterNode;
  timer: any = null;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.pre = ctx.createDelay(1);
    this.conv = ctx.createConvolver();
    this.damp = ctx.createBiquadFilter(); this.damp.type = 'lowpass';
    this.input.connect(this.pre).connect(this.conv).connect(this.damp).connect(this.wet);
    this.params = { decay: 2.2, size: 0.7 };
    this.conv.buffer = makeImpulse(ctx, 2.2, 0.7);
  }
  rebuild() {
    const isOffline = typeof OfflineAudioContext !== 'undefined' && this.ctx instanceof OfflineAudioContext;
    const doIt = () => { this.conv.buffer = makeImpulse(this.ctx, this.params.decay, this.params.size); };
    if (isOffline) doIt(); else { clearTimeout(this.timer); this.timer = setTimeout(doIt, 120); }
  }
  setParam(k: string, v: number, t: number) {
    const old = this.params[k];
    this.params[k] = v;
    if (k === 'predelay') ramp(this.pre.delayTime, v, t);
    else if (k === 'damp') ramp(this.damp.frequency, v, t);
    else if ((k === 'decay' || k === 'size') && old !== v) this.rebuild();
  }
}

const DELAY_DIVS = [1 / 8, 1 / 4, 1 / 3, 1 / 2, 3 / 4, 1, 2, 4]; // en negras

class DelayFx extends BaseFx {
  type: FxType = 'delay';
  dL: DelayNode; dR: DelayNode; tL: BiquadFilterNode; tR: BiquadFilterNode;
  selfL: GainNode; selfR: GainNode; crossLR: GainNode; crossRL: GainNode; inR: GainNode; merger: ChannelMergerNode;
  bpm = 120;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.dL = ctx.createDelay(5); this.dR = ctx.createDelay(5);
    this.tL = ctx.createBiquadFilter(); this.tL.type = 'lowpass';
    this.tR = ctx.createBiquadFilter(); this.tR.type = 'lowpass';
    this.selfL = ctx.createGain(); this.selfR = ctx.createGain(); this.crossLR = ctx.createGain(); this.crossRL = ctx.createGain();
    this.inR = ctx.createGain();
    this.merger = ctx.createChannelMerger(2);
    this.input.connect(this.dL);
    this.input.connect(this.inR).connect(this.dR);
    this.dL.connect(this.tL); this.dR.connect(this.tR);
    this.tL.connect(this.selfL).connect(this.dL); this.tR.connect(this.selfR).connect(this.dR);
    this.tL.connect(this.crossLR).connect(this.dR); this.tR.connect(this.crossRL).connect(this.dL);
    this.dL.connect(this.merger, 0, 0); this.dR.connect(this.merger, 0, 1);
    this.merger.connect(this.wet);
    this.params = { time: 3, feedback: 0.4, pingpong: 1 };
  }
  applyRouting(t: number) {
    const fb = this.params.feedback ?? 0.4;
    const pp = (this.params.pingpong ?? 1) >= 0.5;
    ramp(this.selfL.gain, pp ? 0 : fb, t); ramp(this.selfR.gain, pp ? 0 : fb, t);
    ramp(this.crossLR.gain, pp ? fb : 0, t); ramp(this.crossRL.gain, pp ? fb : 0, t);
    ramp(this.inR.gain, pp ? 0 : 1, t);
  }
  applyTime(t: number) {
    const div = DELAY_DIVS[Math.round(this.params.time ?? 3)] ?? 0.5;
    const sec = Math.min(4.9, (60 / this.bpm) * div);
    ramp(this.dL.delayTime, sec, t); ramp(this.dR.delayTime, sec, t);
  }
  setTempo(bpm: number) { this.bpm = bpm; this.applyTime(this.ctx.currentTime); }
  setParam(k: string, v: number, t: number) {
    this.params[k] = v;
    if (k === 'time') this.applyTime(t);
    else if (k === 'feedback' || k === 'pingpong') this.applyRouting(t);
    else if (k === 'tone') { ramp(this.tL.frequency, v, t); ramp(this.tR.frequency, v, t); }
  }
}

class CompressorFx extends BaseFx {
  type: FxType = 'compressor';
  comp: DynamicsCompressorNode; makeup: GainNode;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.comp = ctx.createDynamicsCompressor();
    this.makeup = ctx.createGain();
    this.input.connect(this.comp).connect(this.makeup).connect(this.wet);
  }
  setParam(k: string, v: number, t: number) {
    this.params[k] = v;
    const c = this.comp;
    if (k === 'threshold') ramp(c.threshold, v, t);
    else if (k === 'ratio') ramp(c.ratio, v, t);
    else if (k === 'attack') ramp(c.attack, v, t);
    else if (k === 'release') ramp(c.release, v, t);
    else if (k === 'knee') ramp(c.knee, v, t);
    else if (k === 'makeup') ramp(this.makeup.gain, dbToGain(v), t);
  }
  reduction() { return this.comp.reduction; }
}

function distCurve(drive: number, mode: number): Float32Array {
  const n = 2048; const c = new Float32Array(n);
  const k = 1 + drive * 40;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    if (mode === 1) c[i] = Math.max(-1, Math.min(1, x * k * 0.5));
    else if (mode === 2) c[i] = Math.sin(x * (1 + drive * 6) * Math.PI * 0.5);
    else c[i] = Math.tanh(x * k * 0.35) / Math.tanh(k * 0.35);
  }
  return c;
}

class DistortionFx extends BaseFx {
  type: FxType = 'distortion';
  shaper: WaveShaperNode; tone: BiquadFilterNode; out: GainNode;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.shaper = ctx.createWaveShaper(); this.shaper.oversample = '4x';
    this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass';
    this.out = ctx.createGain();
    this.input.connect(this.shaper).connect(this.tone).connect(this.out).connect(this.wet);
    this.params = { drive: 0.4, mode: 0 };
    this.shaper.curve = distCurve(0.4, 0) as any;
  }
  setParam(k: string, v: number, t: number) {
    const old = this.params[k];
    this.params[k] = v;
    if ((k === 'drive' || k === 'mode') && old !== v) this.shaper.curve = distCurve(this.params.drive, Math.round(this.params.mode)) as any;
    else if (k === 'tone') ramp(this.tone.frequency, v, t);
    else if (k === 'output') ramp(this.out.gain, dbToGain(v), t);
  }
}

const FILTER_TYPES: BiquadFilterType[] = ['lowpass', 'highpass', 'bandpass', 'notch'];
class FilterFx extends BaseFx {
  type: FxType = 'filter';
  f1: BiquadFilterNode; f2: BiquadFilterNode;
  constructor(ctx: BaseAudioContext) {
    super(ctx);
    this.f1 = ctx.createBiquadFilter(); this.f2 = ctx.createBiquadFilter();
    this.input.connect(this.f1).connect(this.f2).connect(this.wet);
    this.params = { mode: 0, slope: 0 };
    this.f2.type = 'allpass';
  }
  setParam(k: string, v: number, t: number) {
    this.params[k] = v;
    if (k === 'mode' || k === 'slope') {
      const ty = FILTER_TYPES[Math.round(this.params.mode)] ?? 'lowpass';
      this.f1.type = ty;
      this.f2.type = Math.round(this.params.slope) ? ty : 'allpass';
    } else if (k === 'cutoff') { ramp(this.f1.frequency, v, t); ramp(this.f2.frequency, v, t); }
    else if (k === 'q') { ramp(this.f1.Q, v, t); ramp(this.f2.Q, Math.round(this.params.slope) ? v : 0.7, t); }
  }
}

export function createFx(ctx: BaseAudioContext, slot: FxSlot, bpm: number): FxInstance {
  let fx: BaseFx;
  switch (slot.type) {
    case 'eq': fx = new EqFx(ctx); break;
    case 'reverb': fx = new ReverbFx(ctx); break;
    case 'delay': fx = new DelayFx(ctx); break;
    case 'compressor': fx = new CompressorFx(ctx); break;
    case 'distortion': fx = new DistortionFx(ctx); break;
    case 'filter': fx = new FilterFx(ctx); break;
    default: throw new Error('los efectos nativos los crea el grafo (NativeFx)');
  }
  fx.setTempo(bpm);
  const t = ctx.currentTime;
  // aplicar valores iniciales sin rampa
  for (const [k, v] of Object.entries(slot.params)) fx.setParam(k, v, t);
  fx.dry.gain.value = 1 - slot.mix; fx.wet.gain.value = slot.mix;
  return fx;
}

export function isCompressor(fx: FxInstance): fx is FxInstance & { reduction(): number } {
  return fx.type === 'compressor';
}
