// Aplicación empaquetada (sin variables de entorno ni carpeta de desarrollo): motor nativo y biblioteca desde
// resources/, sonido por JACK, export nativo = web.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const exe = process.argv[2];
const env = { ...process.env, XDG_CONFIG_HOME: '/tmp/e15cfg' }; delete env.PULSAR_HOST; delete env.PULSAR_LIB;
const app = await _electron.launch({ executablePath: exe, args: ['--no-sandbox'], env, cwd: '/tmp' });
const page = await app.firstWindow();
const errs = [];
page.on('dialog', (d) => d.dismiss().catch(() => {}));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text()); });
await page.waitForFunction(() => window.__pulsar, null, { timeout: 30000 }); await page.waitForTimeout(2500);
const P = (f, a) => page.evaluate(f, a);
const info = await P(async () => ({ dirs: await window.pulsarLib.dirs(), host: __pulsar.native.useNative.getState().available ?? null, title: document.title }));
console.log('info', JSON.stringify(info));
await page.mouse.click(1200, 900);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
const r = await P(async () => {
  const cur = await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native');
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const id = __pulsar.actions.addChannel('multi', { name: 'Cuerdas', instrumentId: 'lib:string-ensemble' });
  st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[id] = [{ id: 'a', key: 60, start: 0, len: 192, vel: 0.8 }, { id: 'b', key: 67, start: 0, len: 192, vel: 0.8 }]; });
  const p = st.getState().project;
  const nat = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
  __pulsar.nativeEngine.setEngineMode(false);
  const web = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
  __pulsar.nativeEngine.setEngineMode(true);
  let sab = 0, saa = 0, sbb = 0; const a = nat.getChannelData(0), b = web.getChannelData(0); for (let i = 0; i < a.length; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; }
  __pulsar.engine.setPosition(0); __pulsar.engine.play();
  let mx = 0; const t = performance.now(); while (performance.now() - t < 1200) { await new Promise((r) => setTimeout(r, 40)); const m = __pulsar.nativeEngine.useAudioDevice.getState().meters; if (m?.master) mx = Math.max(mx, ...m.master); }
  __pulsar.engine.stop();
  return { device: cur.type + ' ' + cur.sampleRate + '/' + cur.bufferSize, corr: +(sab / Math.sqrt(saa * sbb)).toFixed(5), rms: +Math.sqrt(saa / a.length).toFixed(4), livePeak: +mx.toFixed(3) };
});
console.log('motor', JSON.stringify(r));
console.log('RESULTADO', r.corr > 0.999 && r.livePeak > 0.01 && /resources/.test(info.dirs.builtin) ? 'OK' : 'MAL');
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
app.process().kill();
