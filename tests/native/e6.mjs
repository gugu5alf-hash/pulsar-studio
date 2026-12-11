import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({ executablePath: '/home/user/daw/node_modules/electron/dist/electron', args: ['--no-sandbox', '/home/user/daw'], env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' } });
const page = await app.firstWindow();
await page.waitForTimeout(2500);
const out = await page.evaluate(async () => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const n = __pulsar.native.useNative.getState();
  const syn = n.list.find((x) => x.name === 'Pulsar Test Synth'), gain = n.list.find((x) => x.name === 'Pulsar Test Gain');
  __pulsar.actions.addNativeInstrument(syn);
  const id2 = __pulsar.actions.addChannel('synth');
  const P = st.getState().project; const c1 = P.channels[0], c2 = P.channels.find((c) => c.id === id2);
  st.mutate('n', (q) => { const pt = q.patterns.find((x) => x.id === q.currentPattern); pt.notes[c1.id] = [{ id: 'n1', key: 69, start: 0, len: 96, vel: 1 }]; pt.notes[c2.id] = [{ id: 'n2', key: 57, start: 192, len: 96, vel: 1 }]; q.channels.find((c) => c.id === id2).mixerTrack = 7; });
  __pulsar.actions.insertNativeEffect(c1.mixerTrack, gain);
  const on = (b, i0 = 0) => { const x = b.getChannelData(0); return x.findIndex((v, i) => i >= i0 && Math.abs(v) > 1e-4); };
  const r = await __pulsar.renderMulti(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }, [c1.mixerTrack, 7, 10, -1]);
  const spb = 48000 / 2; // 120 bpm: negra = 0.5 s; nota 2 en tick 192 (= 2 negras si PPQ 96)
  return { tracks: [c1.mixerTrack, 7], mix: on(r.mix), mixSecond: on(r.mix, 30000), stems: [...r.stems.entries()].map(([k, b]) => [k, on(b), b.length]), len: r.mix.length };
});
console.log(JSON.stringify(out));
await app.close();
