// Motor nativo en vivo (JACK dummy) + comparación de export nativo vs Web Audio.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import { spawn } from 'child_process';
import fs from 'fs';
const app = await _electron.launch({
  executablePath: '/home/user/daw/node_modules/electron/dist/electron',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '/home/user/daw'],
  env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' },
});
app.process().stderr.on('data', (d) => { const s = d.toString(); if (/error|pulsar-host/i.test(s)) process.stderr.write('[electron] ' + s); });
const page = await app.firstWindow();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await page.waitForTimeout(3000);
const P = (f, a) => page.evaluate(f, a);
console.log('arranque', JSON.stringify(await P(() => { const d = __pulsar.nativeEngine.useAudioDevice.getState(); return { backend: __pulsar.engine.backend, types: d.types.map((t) => [t.name, t.outputs.length]), cur: d.current && { type: d.current.type, out: d.current.output, sr: d.current.sampleRate, buf: d.current.bufferSize }, err: d.error }; })));
const cur = await P(async () => { const c = await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); return c; });
console.log('JACK', JSON.stringify({ type: cur.type, out: cur.output, sr: cur.sampleRate, buf: cur.bufferSize, sizes: cur.sizes, outLat: cur.outputLatency }));
await page.mouse.click(1200, 900);
// proyecto: Tri-Synth seno A4 (1 compás) + nota del sampler
const id = await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = [];
  d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; });
  d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const id = __pulsar.actions.addChannel('synth');
  st.mutate('s', (q) => { const c = q.channels.find((x) => x.id === id); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'sine', level: i === 0 ? 1 : 0, coarse: 0, fine: 0 })); c.synth.glide = 0; c.synth.cutoff = 18000; c.synth.filterEnv = 0; c.synth.attack = 0.001; c.synth.sustain = 1;
    q.patterns.find((x) => x.id === q.currentPattern).notes[id] = [{ id: 'n', key: 69, start: 0, len: 96 * 8, vel: 1 }]; });
  return id;
});
// grabar la salida real del cliente JACK de pulsar-host
const ports = (await new Promise((r) => { const p = spawn('jack_lsp'); let o = ''; p.stdout.on('data', (d) => o += d); p.on('close', () => r(o)); })).split('\n').filter((l) => /^(?!system)/.test(l) && /out/i.test(l) && l.trim());
console.log('puertos', ports);
try { fs.unlinkSync('/tmp/e7.wav'); } catch {}
const rec = spawn('jack_rec', ['-f', '/tmp/e7.wav', '-d', '3', ...ports.slice(0, 2)]);
await page.waitForTimeout(300);
await P(() => { __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await page.waitForTimeout(1500);
const live = await P(() => { const d = __pulsar.nativeEngine.useAudioDevice.getState(); return { meters: d.meters && { load: d.meters.load, xruns: d.meters.xruns }, t: __pulsar.engine.now(), playing: __pulsar.store.getState().playing }; });
console.log('en vivo', JSON.stringify(live));
await new Promise((r) => rec.on('close', r));
await P(() => __pulsar.engine.stop());
// análisis del WAV grabado
const wav = fs.readFileSync('/tmp/e7.wav');
let off = 12, fmt; while (off < wav.length) { const idS = wav.toString('ascii', off, off + 4); const sz = wav.readUInt32LE(off + 4); if (idS === 'fmt ') fmt = { ch: wav.readUInt16LE(off + 10), sr: wav.readUInt32LE(off + 12), bits: wav.readUInt16LE(off + 22), fmt: wav.readUInt16LE(off + 8) }; if (idS === 'data') { off += 8; break; } off += 8 + sz; }
const n = Math.floor((wav.length - off) / (fmt.bits / 8) / fmt.ch); const L = new Float32Array(n);
for (let i = 0; i < n; i++) { const p = off + i * fmt.ch * (fmt.bits / 8); L[i] = fmt.bits === 32 ? (fmt.fmt === 3 ? wav.readFloatLE(p) : wav.readInt32LE(p) / 2147483648) : fmt.bits === 16 ? wav.readInt16LE(p) / 32768 : (wav.readIntLE(p, 3) / 8388608); }
let peak = 0, first = -1; for (let i = 0; i < n; i++) { const a = Math.abs(L[i]); if (a > peak) peak = a; if (first < 0 && a > 0.01) first = i; }
const freq = (x, sr, a, b) => { let zc = 0, f = -1, l = -1; for (let i = a + 1; i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) { zc++; if (f < 0) f = i; l = i; } return (zc - 1) / ((l - f) / sr); };
console.log('grabado JACK', JSON.stringify({ fmt, frames: n, peak: +peak.toFixed(4), onset: first, hz: first >= 0 ? +freq(L, fmt.sr, first + 100, Math.min(n, first + 40000)).toFixed(1) : null }));
// export: nativo vs Web Audio
const cmp = await P(async () => {
  const st = __pulsar.store; const p = st.getState().project;
  const an = (b) => { const x = b.getChannelData(0); let pk = 0, on = -1, zc = 0, f = -1, l = -1; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; if (on < 0 && a > 0.001) on = i; } for (let i = 4801; i < 40000; i++) if (x[i - 1] < 0 && x[i] >= 0) { zc++; if (f < 0) f = i; l = i; } return { len: x.length, peak: +pk.toFixed(4), onset: on, hz: +((zc - 1) / ((l - f) / 48000)).toFixed(1) }; };
  const nat = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 });
  __pulsar.nativeEngine.setEngineMode(false);
  const web = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 });
  __pulsar.nativeEngine.setEngineMode(true);
  const a = nat.getChannelData(0), b = web.getChannelData(0); let d = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return { nativo: an(nat), web: an(web), difMax: +d.toFixed(5) };
});
console.log('export', JSON.stringify(cmp));
console.log(errs.join('\n') || 'sin errores');
await app.process().kill(); process.exit(0);
