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
const probe = await P(async () => {
  const st = __pulsar.store; const out = {};
  const pk = (b) => { const x = b.getChannelData(0); let m = 0, m2 = 0; for (let i = 0; i < x.length; i++) { m = Math.max(m, Math.abs(x[i])); if (i > 40000 && i < 80000) m2 = Math.max(m2, Math.abs(x[i])); } return [+m.toFixed(4), +m2.toFixed(4)]; };
  const both = async (name) => { const p = st.getState().project; const n = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }); __pulsar.nativeEngine.setEngineMode(false); const w = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }); __pulsar.nativeEngine.setEngineMode(true); out[name] = [pk(n), pk(w)]; };
  const p0 = st.getState().project; out.info = { ch: p0.channels.map((c) => [c.vol, c.pan, c.mixerTrack]), mx: p0.mixer.filter((m) => m.id === 0 || m.id === p0.channels[0].mixerTrack).map((m) => [m.id, m.vol, m.pan, m.gain, m.routes]), master: p0.masterVol };
  await both('base');
  st.mutate('x', (q) => { q.masterVol = 1; }); await both('master1');
  st.mutate('x', (q) => { q.mixer.forEach((m) => { m.vol = 1; m.gain = 1; }); }); await both('mix1');
  st.mutate('x', (q) => { q.channels[0].vol = 1; }); await both('ch1');
  return out;
});
console.log('sonda', JSON.stringify(probe));
await app.process().kill(); process.exit(0);
