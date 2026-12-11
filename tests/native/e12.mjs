// Importación SFZ/SF2 en escritorio (diálogo nativo simulado en el proceso principal), archivos en la carpeta de
// usuario, motor nativo leyendo las muestras importadas (export nativo = web) y persistencia al reiniciar.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import fs from 'fs';
const launch = async () => {
  const app = await _electron.launch({
    executablePath: '/home/user/daw/node_modules/electron/dist/electron',
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '/home/user/daw'],
    env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host', XDG_CONFIG_HOME: '/tmp/e12cfg' },
  });
  const page = await app.firstWindow();
  page.on('dialog', (d) => d.dismiss().catch(() => {}));
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text()); });
  await page.waitForFunction(() => window.__pulsar, null, { timeout: 30000 }); await page.waitForTimeout(2000);
  await page.evaluate(async () => { await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); });
  await page.mouse.click(1200, 900);
  await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
  return { app, page };
};
const errs = [];
const fakeDialog = (app, file) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] }); }, file);
const cmp = (page, ref, notes) => page.evaluate(async ([ref, notes]) => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const chId = __pulsar.actions.addChannel('multi', { name: 'imp', instrumentId: ref });
  st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[chId] = notes.map(([key, vel], i) => ({ id: 'n' + i, key, start: i * 96, len: 90, vel })); });
  const p = st.getState().project;
  const nat = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 1 });
  __pulsar.nativeEngine.setEngineMode(false);
  const web = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 1 });
  __pulsar.nativeEngine.setEngineMode(true);
  let sab = 0, saa = 0, sbb = 0, pa = 0;
  for (let c = 0; c < 2; c++) { const a = nat.getChannelData(c), b = web.getChannelData(c); for (let i = 0; i < a.length; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; pa = Math.max(pa, Math.abs(a[i])); } }
  return { corr: +(sab / Math.sqrt(saa * sbb || 1)).toFixed(5), dB: +(10 * Math.log10(saa / (sbb || 1e-30))).toFixed(2), peakNat: +pa.toFixed(3) };
}, [ref, notes]);

let { app, page } = await launch();
const P = (f, a) => page.evaluate(f, a);
console.log('carpetas', JSON.stringify(await P(() => window.pulsarLib.dirs())));
// SFZ
await fakeDialog(app, '/home/user/tests/sfztest/Prueba Instrumento.sfz');
await P(() => __pulsar.instrumentsUi.importSfzFlow());
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().user.length >= 1, null, { timeout: 20000 });
const u1 = await P(() => __pulsar.instruments.useInstruments.getState().user);
const chans = await P(() => __pulsar.store.getState().project.channels.filter((c) => c.kind === 'multi').map((c) => c.instrumentId));
console.log('SFZ', JSON.stringify(u1), 'canal añadido', JSON.stringify(chans));
console.log('archivos', JSON.stringify(fs.readdirSync('/tmp/e12cfg/' + fs.readdirSync('/tmp/e12cfg')[0] + '/instruments', { recursive: true })));
const c1 = await cmp(page, 'user:' + u1[0].id, [[57, 0.9], [69, 0.9], [60, 0.3]]);
console.log('SFZ nativo vs web', JSON.stringify(c1));
// SF2
await fakeDialog(app, '/home/user/libsrc/GeneralUser-GS/GeneralUser-GS.sf2');
await P(() => __pulsar.instrumentsUi.importSf2Flow());
await page.waitForSelector('.modal .mt:has-text("Importar SoundFont")', { timeout: 30000 });
await page.fill('.modal input[type=text]', 'Strings');
await page.locator('.modal label').first().locator('input[type=checkbox]').check();
await page.click('.modal button:has-text("Importar")');
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().user.length >= 2, null, { timeout: 60000 });
const u2 = await P(() => __pulsar.instruments.useInstruments.getState().user);
console.log('SF2', JSON.stringify(u2.map((u) => [u.id, u.zones])));
const c2 = await cmp(page, 'user:' + u2[1].id, [[48, 0.9], [60, 0.7], [72, 0.5], [67, 1]]);
console.log('SF2 nativo vs web', JSON.stringify(c2));
app.process().kill(); await new Promise((r) => setTimeout(r, 2000));
// reinicio
({ app, page } = await launch());
const u3 = await page.evaluate(() => __pulsar.instruments.useInstruments.getState().user.map((u) => u.id));
const c3 = await cmp(page, 'user:' + u2[1].id, [[60, 0.9]]);
console.log('tras reiniciar', JSON.stringify(u3), JSON.stringify(c3));
await page.evaluate((id) => __pulsar.instruments.removeUserInstrument(id), u1[0].id);
const u4 = await page.evaluate(() => __pulsar.instruments.useInstruments.getState().user.map((u) => u.id));
const dirGone = !fs.existsSync('/tmp/e12cfg/' + fs.readdirSync('/tmp/e12cfg')[0] + '/instruments/' + u1[0].id);
console.log('borrado', JSON.stringify(u4), 'carpeta eliminada', dirGone);
const ok = c1.corr > 0.999 && c2.corr > 0.999 && c3.corr > 0.999 && c1.peakNat > 0.01 && c2.peakNat > 0.01 && u3.length === 2 && u4.length === 1 && dirGone;
console.log('RESULTADO', ok ? 'OK' : 'MAL');
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
app.process().kill();
