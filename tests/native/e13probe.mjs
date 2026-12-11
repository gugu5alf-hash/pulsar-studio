import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({ executablePath: '/home/user/daw/node_modules/electron/dist/electron', args: ['--no-sandbox', '/home/user/daw'], env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host', XDG_CONFIG_HOME: '/tmp/e13cfg' } });
const page = await app.firstWindow(); page.on('dialog', (d) => d.dismiss().catch(() => {}));
await page.waitForFunction(() => window.__pulsar, null, { timeout: 30000 }); await page.waitForTimeout(2000);
const P = (f, a) => page.evaluate(f, a);
await P(async () => { await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); });
await page.mouse.click(1200, 900); await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 }); console.log('listo');
for (const [rev, vol, bend, inst] of [[0,0,0,'lib:grand-piano'],[1,0,0,'lib:grand-piano'],[0,1,0,'lib:grand-piano'],[0,0,1,'lib:grand-piano'],[0,0,1,'synth'],[0,0,1,'lib:synth-pad']]) {
  const r = await P(async ([rev, vol, bend, inst]) => {
    const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d);
    const id = inst === 'synth' ? __pulsar.actions.addChannel('synth') : __pulsar.actions.addChannel('multi', { name: 'P', instrumentId: inst });
    st.mutate('x', (d) => { const c = d.channels.find((x) => x.id === id); c.mixerTrack = 3; const pat = d.patterns.find((x) => x.id === d.currentPattern); pat.length = 64; pat.notes[id] = [{ id: 'a', key: 60, start: 0, len: 384 * 3, vel: 0.9 }, { id: 'b', key: 67, start: 384, len: 384 * 2, vel: 0.7 }];
      d.clips.push({ id: 'pc', kind: 'pattern', track: 0, start: 0, length: 384 * 4, offset: 0, patternId: pat.id }); });
    if (vol) __pulsar.actions.createAutomation(`ch:${id}:vol`);
    if (bend) __pulsar.actions.createAutomation(`ch:${id}:bend`);
    st.mutate('y', (d) => { for (const a of d.automations) a.points = a.target.endsWith('vol') ? [{ t: 0, v: 1 }, { t: 384 * 4, v: 0 }] : [{ t: 0, v: 0.5 }, { t: 384, v: 0.5 }, { t: 384 * 2, v: 1 }]; });
    if (rev) __pulsar.actions.setFxSlot(3, 0, 'reverb');
    st.setState({ mode: 'song' });
    const p = st.getState().project;
    const nat = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 0.5 });
    __pulsar.nativeEngine.setEngineMode(false);
    const web = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 0.5 });
    __pulsar.nativeEngine.setEngineMode(true);
    const seg = []; const a = nat.getChannelData(0), b = web.getChannelData(0);
    for (let s0 = 0; s0 + 24000 <= a.length; s0 += 24000) { let x = 0, y = 0, z = 0; for (let i = s0; i < s0 + 24000; i++) { x += a[i] * b[i]; y += a[i] * a[i]; z += b[i] * b[i]; } seg.push(+(x / Math.sqrt(y * z || 1)).toFixed(3)); }
    return seg;
  }, [rev, vol, bend, inst]);
  console.log(JSON.stringify({ rev, vol, bend, inst }), JSON.stringify(r));
}
app.process().kill();
