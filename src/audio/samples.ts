// Registro de samples: sonidos incorporados (sintetizados aquí mismo, 100% originales)
// y samples importados por el usuario. Mantiene AudioBuffers fuera del estado.

const SR = 44100;

export interface BuiltinDef { key: string; name: string; folder: string; dur: number; gen: (ctx: OfflineAudioContext) => void }

function noiseBuffer(ctx: BaseAudioContext, dur: number, seed = 1) {
  const b = ctx.createBuffer(1, Math.ceil(dur * ctx.sampleRate), ctx.sampleRate);
  const d = b.getChannelData(0);
  let s = seed * 9301 + 49297;
  for (let i = 0; i < d.length; i++) { s = (s * 9301 + 49297) % 233280; d[i] = (s / 233280) * 2 - 1; }
  return b;
}

function kick(f0: number, f1: number, decay: number, click: number, drive = 0) {
  return (ctx: OfflineAudioContext) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(f0, 0);
    o.frequency.exponentialRampToValueAtTime(f1, 0.08);
    o.frequency.exponentialRampToValueAtTime(f1 * 0.8, decay);
    g.gain.setValueAtTime(1, 0);
    g.gain.setTargetAtTime(0, 0.02, decay / 4);
    let last: AudioNode = g;
    o.connect(g);
    if (drive > 0) {
      const ws = ctx.createWaveShaper();
      const c = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(x * (1 + drive * 8)); }
      ws.curve = c; g.connect(ws); last = ws;
    }
    last.connect(ctx.destination);
    o.start(0); o.stop(decay * 2 + 0.1);
    if (click > 0) {
      const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, 0.02, 3);
      const ng = ctx.createGain(); ng.gain.setValueAtTime(click, 0); ng.gain.exponentialRampToValueAtTime(0.001, 0.015);
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1500;
      n.connect(hp).connect(ng).connect(ctx.destination); n.start(0);
    }
  };
}

function snare(tone: number, noiseDecay: number, bodyLevel: number, hpf = 1200) {
  return (ctx: OfflineAudioContext) => {
    const o = ctx.createOscillator(); o.type = 'triangle';
    o.frequency.setValueAtTime(tone * 1.6, 0); o.frequency.exponentialRampToValueAtTime(tone, 0.03);
    const og = ctx.createGain(); og.gain.setValueAtTime(bodyLevel, 0); og.gain.exponentialRampToValueAtTime(0.001, 0.15);
    o.connect(og).connect(ctx.destination); o.start(0); o.stop(0.3);
    const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, noiseDecay * 3, 7);
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hpf;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.8, 0); ng.gain.exponentialRampToValueAtTime(0.001, noiseDecay);
    n.connect(f).connect(ng).connect(ctx.destination); n.start(0);
  };
}

function clap(spread: number, tail: number) {
  return (ctx: OfflineAudioContext) => {
    const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, tail + 0.2, 11);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 1.2;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, 0);
    for (let i = 0; i < 4; i++) {
      const t = i * spread;
      g.gain.setValueAtTime(1, t); g.gain.exponentialRampToValueAtTime(0.15, t + spread * 0.9);
    }
    g.gain.setValueAtTime(0.6, 4 * spread); g.gain.exponentialRampToValueAtTime(0.001, 4 * spread + tail);
    n.connect(bp).connect(g).connect(ctx.destination); n.start(0);
  };
}

function hat(decay: number, hpf: number, metallic = true) {
  return (ctx: OfflineAudioContext) => {
    const out = ctx.createGain(); out.gain.setValueAtTime(0.7, 0); out.gain.exponentialRampToValueAtTime(0.001, decay);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = hpf;
    hp.connect(out).connect(ctx.destination);
    if (metallic) {
      [205, 304, 369, 522, 540, 800].forEach((f) => {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f * 1.7;
        const g = ctx.createGain(); g.gain.value = 0.12; o.connect(g).connect(hp); o.start(0); o.stop(decay + 0.05);
      });
    }
    const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, decay + 0.05, 5);
    const ng = ctx.createGain(); ng.gain.value = 0.5; n.connect(ng).connect(hp); n.start(0);
  };
}

function tonal(freq: number, type: OscillatorType, decay: number, pitchDrop = 0, level = 0.7) {
  return (ctx: OfflineAudioContext) => {
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(freq * (1 + pitchDrop), 0); o.frequency.exponentialRampToValueAtTime(freq, 0.04);
    const g = ctx.createGain(); g.gain.setValueAtTime(level, 0); g.gain.exponentialRampToValueAtTime(0.001, decay);
    o.connect(g).connect(ctx.destination); o.start(0); o.stop(decay + 0.05);
  };
}

function shaker(ctx: OfflineAudioContext) {
  const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, 0.2, 13);
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 6500; bp.Q.value = 2;
  const g = ctx.createGain(); g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(0.9, 0.03); g.gain.exponentialRampToValueAtTime(0.001, 0.14);
  n.connect(bp).connect(g).connect(ctx.destination); n.start(0);
}

function cowbell(ctx: OfflineAudioContext) {
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 800; bp.Q.value = 3;
  const g = ctx.createGain(); g.gain.setValueAtTime(0.8, 0); g.gain.exponentialRampToValueAtTime(0.001, 0.4);
  bp.connect(g).connect(ctx.destination);
  [540, 800].forEach((f) => { const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = f; o.connect(bp); o.start(0); o.stop(0.45); });
}

function chord(notes: number[], type: OscillatorType, dur: number, cutoff: number) {
  return (ctx: OfflineAudioContext) => {
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(cutoff * 3, 0); f.frequency.exponentialRampToValueAtTime(cutoff, 0.3);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, 0); g.gain.linearRampToValueAtTime(0.35, 0.01); g.gain.exponentialRampToValueAtTime(0.001, dur);
    f.connect(g).connect(ctx.destination);
    notes.forEach((m) => {
      [-7, 7].forEach((det) => {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = 440 * Math.pow(2, (m - 69) / 12); o.detune.value = det;
        o.connect(f); o.start(0); o.stop(dur + 0.05);
      });
    });
  };
}

function riser(up: boolean, dur: number) {
  return (ctx: OfflineAudioContext) => {
    const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, dur, 17);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4;
    bp.frequency.setValueAtTime(up ? 300 : 9000, 0); bp.frequency.exponentialRampToValueAtTime(up ? 9000 : 200, dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(up ? 0.05 : 0.8, 0); g.gain.linearRampToValueAtTime(up ? 0.8 : 0.001, dur);
    n.connect(bp).connect(g).connect(ctx.destination); n.start(0);
  };
}

function impact(ctx: OfflineAudioContext) {
  kick(120, 30, 1.6, 0.6, 0.5)(ctx);
  const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, 2, 21);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(8000, 0); lp.frequency.exponentialRampToValueAtTime(200, 1.5);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.5, 0); g.gain.exponentialRampToValueAtTime(0.001, 1.8);
  n.connect(lp).connect(g).connect(ctx.destination); n.start(0);
}

function drumLoop(ctx: OfflineAudioContext) {
  // Loop de 1 compás a 120 BPM (2 s): kick / snare / hats
  const beat = 0.5;
  const k = (t: number) => { const o = ctx.createOscillator(); const g = ctx.createGain(); o.frequency.setValueAtTime(150, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.08); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.35); o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.4); };
  const s = (t: number) => { const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, 0.25, 7); const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1500; const g = ctx.createGain(); g.gain.setValueAtTime(0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.2); n.connect(f).connect(g).connect(ctx.destination); n.start(t); };
  const h = (t: number, a: number) => { const n = ctx.createBufferSource(); n.buffer = noiseBuffer(ctx, 0.08, 5); const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 8000; const g = ctx.createGain(); g.gain.setValueAtTime(a, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05); n.connect(f).connect(g).connect(ctx.destination); n.start(t); };
  [0, 1.5, 2.5].forEach((b) => k(b * beat));
  [1, 3].forEach((b) => s(b * beat));
  for (let i = 0; i < 8; i++) h(i * beat / 2, i % 2 ? 0.25 : 0.4);
}

export const BUILTINS: BuiltinDef[] = [
  { key: 'kick_deep', name: 'Kick Deep', folder: 'Kicks', dur: 0.8, gen: kick(160, 48, 0.5, 0.3) },
  { key: 'kick_punch', name: 'Kick Punch', folder: 'Kicks', dur: 0.5, gen: kick(220, 55, 0.28, 0.6, 0.3) },
  { key: 'kick_808', name: 'Kick Boom 808', folder: 'Kicks', dur: 1.6, gen: kick(120, 42, 1.2, 0.2, 0.15) },
  { key: 'kick_hard', name: 'Kick Hard', folder: 'Kicks', dur: 0.5, gen: kick(260, 60, 0.25, 0.8, 0.8) },
  { key: 'snare_tight', name: 'Snare Tight', folder: 'Snares', dur: 0.4, gen: snare(190, 0.18, 0.6) },
  { key: 'snare_fat', name: 'Snare Fat', folder: 'Snares', dur: 0.6, gen: snare(160, 0.32, 0.8, 900) },
  { key: 'snare_rim', name: 'Rimshot', folder: 'Snares', dur: 0.2, gen: tonal(1700, 'triangle', 0.06, 0.3, 0.8) },
  { key: 'clap_1', name: 'Clap Studio', folder: 'Claps', dur: 0.6, gen: clap(0.011, 0.25) },
  { key: 'clap_2', name: 'Clap Wide', folder: 'Claps', dur: 0.9, gen: clap(0.016, 0.45) },
  { key: 'hat_closed', name: 'Hat Closed', folder: 'Hi-hats', dur: 0.12, gen: hat(0.06, 7000) },
  { key: 'hat_closed2', name: 'Hat Tick', folder: 'Hi-hats', dur: 0.08, gen: hat(0.035, 9000, false) },
  { key: 'hat_open', name: 'Hat Open', folder: 'Hi-hats', dur: 0.6, gen: hat(0.4, 6500) },
  { key: 'ride', name: 'Ride Ping', folder: 'Hi-hats', dur: 1.2, gen: hat(1.0, 4000) },
  { key: 'perc_shaker', name: 'Shaker', folder: 'Percussion', dur: 0.2, gen: shaker },
  { key: 'perc_cowbell', name: 'Cowbell', folder: 'Percussion', dur: 0.5, gen: cowbell },
  { key: 'perc_tom_lo', name: 'Tom Low', folder: 'Percussion', dur: 0.6, gen: tonal(110, 'sine', 0.5, 0.6, 0.9) },
  { key: 'perc_tom_hi', name: 'Tom High', folder: 'Percussion', dur: 0.5, gen: tonal(200, 'sine', 0.35, 0.6, 0.9) },
  { key: 'perc_block', name: 'Wood Block', folder: 'Percussion', dur: 0.15, gen: tonal(900, 'sine', 0.08, 0.2, 0.9) },
  { key: 'perc_conga', name: 'Conga Slap', folder: 'Percussion', dur: 0.4, gen: tonal(330, 'triangle', 0.25, 0.4, 0.9) },
  { key: 'smp_stab', name: 'Chord Stab Cm', folder: 'Samples', dur: 1.2, gen: chord([60, 63, 67, 70], 'sawtooth', 1.0, 1800) },
  { key: 'smp_pluck', name: 'Pluck C5', folder: 'Samples', dur: 0.8, gen: chord([60], 'square', 0.6, 2500) },
  { key: 'smp_bass', name: 'Sub Bass C3', folder: 'Samples', dur: 1.2, gen: tonal(65.41, 'sine', 1.1, 0, 0.9) },
  { key: 'smp_riser', name: 'Noise Riser', folder: 'Samples', dur: 4, gen: riser(true, 4) },
  { key: 'smp_down', name: 'Downlifter', folder: 'Samples', dur: 2, gen: riser(false, 2) },
  { key: 'smp_impact', name: 'Impact', folder: 'Samples', dur: 2, gen: impact },
  { key: 'loop_drums', name: 'Drum Loop 120', folder: 'Samples', dur: 2, gen: drumLoop },
];

export const builtinId = (key: string) => `b:${key}`;

export interface SampleEntry { id: string; name: string; buffer: AudioBuffer; raw?: ArrayBuffer; mime?: string; peaks?: Float32Array }

const registry = new Map<string, SampleEntry>();
const listeners = new Set<() => void>();
export const onSamplesChanged = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const emit = () => listeners.forEach((f) => f());

const derived = new Map<string, SampleEntry>();
export function getSample(id: string | undefined) { return id ? registry.get(id) ?? derived.get(id) : undefined; }
/** Buffers derivados (time-stretch): no aparecen en el Browser ni se guardan en el proyecto. */
export function registerDerived(id: string, buffer: AudioBuffer) {
  derived.set(id, { id, name: '', buffer });
  if (derived.size > 64) derived.delete(derived.keys().next().value!);
}
export function getDerived(id: string) { return derived.get(id)?.buffer; }
export function allSamples() { return [...registry.values()]; }

export async function generateBuiltins() {
  await Promise.all(BUILTINS.map(async (b) => {
    if (registry.has(builtinId(b.key))) return;
    const ctx = new OfflineAudioContext(1, Math.ceil(b.dur * SR), SR);
    b.gen(ctx);
    const buf = await ctx.startRendering();
    normalize(buf, 0.9);
    registry.set(builtinId(b.key), { id: builtinId(b.key), name: b.name, buffer: buf });
  }));
  emit();
}

function normalize(buf: AudioBuffer, target: number) {
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i])); }
  if (peak > 0) { const k = target / peak; for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; } }
}

let decodeCtx: OfflineAudioContext | null = null;
export async function decodeAudio(data: ArrayBuffer): Promise<AudioBuffer> {
  if (!decodeCtx) decodeCtx = new OfflineAudioContext(2, 1, SR);
  return await decodeCtx.decodeAudioData(data.slice(0));
}

export async function registerUserSample(id: string, name: string, raw: ArrayBuffer, mime?: string) {
  const buffer = await decodeAudio(raw);
  registry.set(id, { id, name, buffer, raw, mime });
  emit();
  return registry.get(id)!;
}

export function registerBuffer(id: string, name: string, buffer: AudioBuffer) {
  registry.set(id, { id, name, buffer });
  emit();
}

// Picos para dibujar formas de onda (min/max intercalados)
export function getPeaks(id: string, buckets = 2048): Float32Array | null {
  const e = registry.get(id);
  if (!e) return null;
  if (e.peaks && e.peaks.length === buckets * 2) return e.peaks;
  const d = e.buffer.getChannelData(0);
  const d2 = e.buffer.numberOfChannels > 1 ? e.buffer.getChannelData(1) : d;
  const out = new Float32Array(buckets * 2);
  const per = d.length / buckets;
  for (let b = 0; b < buckets; b++) {
    let mn = 1, mx = -1;
    const s = Math.floor(b * per), en = Math.min(d.length, Math.floor((b + 1) * per) + 1);
    for (let i = s; i < en; i++) { const v = (d[i] + d2[i]) * 0.5; if (v < mn) mn = v; if (v > mx) mx = v; }
    out[b * 2] = mn; out[b * 2 + 1] = mx;
  }
  e.peaks = out;
  return out;
}
