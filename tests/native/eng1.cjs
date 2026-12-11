// Prueba del motor nativo sin Electron: render offline de un Tri-Synth y de un sample, efectos y PDC.
const { NativeHost } = require('/home/user/daw/electron/native-host.cjs');
const h = new NativeHost('/home/user/daw/native/bin/pulsar-host');
h.on('log', (l) => process.stderr.write('[host] ' + l));
const renders = new Map();
h.on('render', (ab) => { const dv = new DataView(ab); const rid = dv.getUint32(0, true), nch = dv.getUint32(4, true), n = dv.getUint32(8, true); const f = new Float32Array(ab, 12, nch * n); const r = renders.get(rid); for (let c = 0; c < nch; c++) r.ch[c].push(f.slice(c * n, (c + 1) * n)); });
let rid = 0;
async function render(model, evs, frames, sr = 48000, stems = []) {
  const id = ++rid; renders.set(id, { ch: Array.from({ length: 2 + stems.length * 2 }, () => []) });
  await h.request('engine.render', { rid: id, model, evs, frames, sampleRate: sr, stems }, 60000);
  const r = renders.get(id); return r.ch.map((parts) => { const o = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; });
}
function sample(id, chans, sr) { const idb = Buffer.from(id); const n = chans[0].length; const b = Buffer.alloc(4 + idb.length + 16 + chans.length * n * 4); let o = 0; b.writeUInt32LE(idb.length, o); o += 4; idb.copy(b, o); o += idb.length; b.writeUInt32LE(chans.length, o); b.writeUInt32LE(n, o + 4); b.writeDoubleLE(sr, o + 8); o += 16; for (const c of chans) { Buffer.from(c.buffer).copy(b, o); o += n * 4; } h.sample(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }
const freq = (x, sr, a, b) => { let zc = 0, f = -1, l = -1; for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) { zc++; if (f < 0) f = i; l = i; } return +((zc - 1) / ((l - f) / sr)).toFixed(1); };
const onset = (x) => x.findIndex((v) => Math.abs(v) > 1e-4);
const peak = (x, a = 0, b = x.length) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i])); return +m.toFixed(4); };
const strip = (id, extra = {}) => ({ id, vol: 1, pan: 0, gain: 1, muted: false, routes: id === 0 ? [] : [0], fx: [], ...extra });
const synthCh = { id: 'c1', kind: 'synth', mixer: 1, vol: 1, pan: 0, mute: false, synth: { osc: [{ wave: 'sine', level: 1, coarse: 0, fine: 0 }, { wave: 'saw', level: 0, coarse: 0, fine: 0 }, { wave: 'saw', level: 0, coarse: 0, fine: 0 }], attack: 0.001, decay: 0.2, sustain: 1, release: 0.05, cutoff: 18000, resonance: 0, filterEnv: 0, glide: 0 } };
(async () => {
  await h.start();
  const res = {};
  const base = { masterVol: 1, bpm: 120, channels: [synthCh], mixer: [strip(0), strip(1)] };
  let o = await render(base, [{ k: 'note', ch: 'c1', key: 69, vel: 1, t: 0.1, dur: 0.5 }], 48000);
  res.synth = { onset: onset(o[0]), freq: freq(o[0], 48000, 6000, 20000), peakL: peak(o[0]), peakR: peak(o[1]), finTrasRelease: peak(o[0], 36000, 48000) };
  // bend +1 (rango 2)
  o = await render({ ...base, channels: [{ ...synthCh, bend: 1 }] }, [{ k: 'note', ch: 'c1', key: 69, vel: 1, t: 0.1, dur: 0.5 }], 48000);
  res.bend = freq(o[0], 48000, 6000, 20000);
  // sample a 44.1k reproducido a 48k (resampleo) en una pista
  const s = new Float32Array(44100).map((_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / 44100)); sample('s1', [s], 44100);
  await new Promise((r) => setTimeout(r, 200));
  o = await render({ ...base, channels: [] }, [{ k: 'sample', sid: 's1', t: 0.05, off: 0, dur: 0.5, mixer: 1, gain: 1, rate: 1 }], 48000);
  res.sample = { onset: onset(o[0]), freq: freq(o[0], 48000, 4000, 20000), peak: peak(o[0]), fin: peak(o[0], 28000, 48000) };
  // EQ: +12 dB en graves a 1 kHz (lowshelf a 1000) -> sube
  o = await render({ ...base, channels: [], mixer: [strip(0), strip(1, { fx: [{ key: 'e1', type: 'eq', enabled: true, mix: 1, params: { lowGain: 12, lowFreq: 4000, midGain: 0, midFreq: 1000, midQ: 1, highGain: 0, highFreq: 6000 } }] })] }, [{ k: 'sample', sid: 's1', t: 0.05, off: 0, dur: 0.8, mixer: 1, gain: 1, rate: 1 }], 48000);
  res.eqLowshelf12dB_ganancia = +(peak(o[0], 20000, 40000) / 0.5).toFixed(3);
  // reverb + delay + compresor + distorsión + filtro: que suenan y no explotan
  for (const [type, params] of [['reverb', { decay: 2, predelay: 0.02, damp: 7000, size: 0.7 }], ['delay', { time: 3, feedback: 0.4, tone: 6000, pingpong: 1 }], ['compressor', { threshold: -24, ratio: 8, attack: 0.003, release: 0.1, knee: 6, makeup: 0 }], ['distortion', { drive: 0.6, mode: 0, tone: 8000, output: 0 }], ['filter', { mode: 0, slope: 1, cutoff: 300, q: 0.7 }]]) {
    o = await render({ ...base, channels: [], mixer: [strip(0), strip(1, { fx: [{ key: 'f' + type, type, enabled: true, mix: 1, params }] })] }, [{ k: 'sample', sid: 's1', t: 0.05, off: 0, dur: 0.3, mixer: 1, gain: 1, rate: 1 }], 96000);
    res[type] = { peakDurante: peak(o[0], 4800, 16000), colaDespues: peak(o[0], 40000, 96000), finite: o[0].every(Number.isFinite) };
  }
  // automatización de volumen del mixer con rampa
  o = await render(base, [{ k: 'note', ch: 'c1', key: 69, vel: 1, t: 0.0, dur: 1.0 }, { k: 'param', target: 'mx:1:vol', v: 1, t: 0.0 }, { k: 'param', target: 'mx:1:vol', v: 0, t: 0.5, ramp: true }], 48000);
  res.rampaVolumen = { p0: peak(o[0], 1000, 3000), pMitad: peak(o[0], 11000, 13000), pFin: peak(o[0], 23500, 26000) };
  console.log(JSON.stringify(res, null, 1));
  h.stop?.(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
