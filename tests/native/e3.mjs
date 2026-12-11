import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({ executablePath: '/home/user/daw/node_modules/electron/dist/electron', args: ['--no-sandbox', '/home/user/daw'], env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' } });
const page = await app.firstWindow();
await page.waitForTimeout(2500);
const P = (f, a) => page.evaluate(f, a);
const out = await P(async () => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const n = __pulsar.native.useNative.getState();
  const syn = n.list.find((x) => x.name === 'Pulsar Test Synth'), gain = n.list.find((x) => x.name === 'Pulsar Test Gain');
  __pulsar.actions.addNativeInstrument(syn);
  const ch = st.getState().project.channels[0];
  st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[ch.id] = [{ id: 'n1', key: 69, start: 0, len: 192, vel: 1 }]; });
  const onset = async () => { const b = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }); const x = b.getChannelData(0); return [x.findIndex((v) => Math.abs(v) > 1e-4), b.length]; };
  const res = {};
  res.soloInstrumento = await onset();
  __pulsar.actions.insertNativeEffect(ch.mixerTrack, gain);
  res.conEfectoEnSuPista = await onset(); { const R = globalThis.__lastRaw; const x = R.full.getChannelData(0); res.raw = [x.findIndex((v) => Math.abs(v) > 1e-4), R.pdc, R.preroll, R.full.length]; }
  { const g = globalThis.__lastRenderGraph; res.dbg = { total: g.totalLatency, strips: [...g.strips.values()].map((s) => [s.id, s.pdc.delayTime.value * 48000, s.fx.filter(Boolean).map((f) => f.bridge ? f.bridge.latency : 'x')]).filter((x) => x[1] || x[2].length), chb: [...g.chBridges.values()].map((x) => x.b.latency) }; }
  st.mutate('m', (q) => { const f = q.mixer.find((m) => m.id === ch.mixerTrack).fx; const s = f.find((x) => x); f[f.indexOf(s)] = null; q.mixer[0].fx[0] = { ...s, id: 'fxm' }; });
  res.conEfectoEnMaster = await onset();
  return res;
});
console.log(JSON.stringify(out));
await app.close();
