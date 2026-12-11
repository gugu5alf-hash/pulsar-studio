// Prueba de extremo a extremo en Electron con pulsar-host y plugins VST3 reales.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import { execSync } from 'child_process';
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
await page.setViewportSize({ width: 1600, height: 950 }).catch(() => {});
await page.waitForTimeout(2500);
const P = (f, a) => page.evaluate(f, a);
console.log('native', JSON.stringify(await P(() => { const n = __pulsar.native.useNative.getState(); return { desktop: n.desktop, available: n.available, info: n.info, error: n.error }; })));
await page.mouse.click(1200, 900);
// navegador de plugins: carpeta extra + escanear (por la interfaz)
await P(() => { const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); }); st.replaceProject(d); st.setState({ mode: 'pattern' });
  const s = st.getState(); const w = { ...s.windows }; for (const k of Object.keys(w)) w[k] = { ...w[k], open: k === 'nativeBrowser' }; st.setState({ windows: w }); });
await page.waitForTimeout(300);
const win = page.locator('[data-win="nativeBrowser"]');
await win.locator('input[placeholder="/ruta/a/plugins"]').fill('/home/user/native-build/test-plugins');
await win.locator('input[placeholder="/ruta/a/plugins"]').press('Enter');
await win.locator('button', { hasText: 'Escanear plugins' }).click();
await page.waitForFunction(() => !__pulsar.native.useNative.getState().scanning && __pulsar.native.useNative.getState().list.length > 0, null, { timeout: 60000 });
console.log('lista', JSON.stringify(await P(() => __pulsar.native.useNative.getState().list.map((d) => [d.name, d.isInstrument]))));
await page.screenshot({ path: '/tmp/e1-browser.png' });
// añadir el sinte (doble clic en la lista) y meter el efecto de ganancia en su pista
await win.locator('.nrow', { hasText: 'Pulsar Test Synth' }).dblclick();
await page.waitForTimeout(300);
const setup = await P(() => {
  const st = __pulsar.store; const p = st.getState().project;
  const ch = p.channels.find((c) => c.kind === 'plugin');
  st.mutate('notas', (d) => { const pat = d.patterns.find((x) => x.id === d.currentPattern); pat.notes[ch.id] = [{ id: 'n1', key: 69, start: 0, len: 96 * 2, vel: 1 }, { id: 'n2', key: 81, start: 96 * 4, len: 96 * 2, vel: 1 }]; pat.length = 16; });
  return { ch: ch.id, track: ch.mixerTrack, ref: ch.pluginRef };
});
console.log('setup', JSON.stringify(setup));
await win.locator('select').selectOption(String(setup.track));
await win.locator('.nrow', { hasText: 'Pulsar Test Gain' }).locator('button').click();
await page.waitForTimeout(1500);
const p1 = await P(() => { const p = __pulsar.store.getState().project; return { plugins: p.plugins.map((x) => [x.name, x.kind]), slot: p.mixer.find((m) => m.fx.some((f) => f?.type === 'plugin'))?.fx.find((f) => f?.type === 'plugin') }; });
console.log('proyecto', JSON.stringify(p1));
// reproducir en vivo y medir
const level = async () => P(async () => { const a = __pulsar.engine.analyser; const b = new Float32Array(2048); let m = 0; for (let k = 0; k < 6; k++) { a.getFloatTimeDomainData(b); for (const v of b) m = Math.max(m, Math.abs(v)); await new Promise((r) => setTimeout(r, 50)); } return +m.toFixed(4); });
await P(() => { __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await page.waitForTimeout(700);
console.log('en vivo: nivel con nota', await level());
await page.waitForTimeout(400);
console.log('en vivo: nivel sin nota', await level());
await P(() => __pulsar.engine.stop());
// ventana del plugin de ganancia: parámetro Gain -> -12 dB desde la interfaz
const gainRef = await P(() => __pulsar.store.getState().project.plugins.find((x) => x.kind === 'effect').id);
await P((r) => __pulsar.store.openPlugin('nplug:' + r), gainRef);
await page.waitForTimeout(800);
const pw = page.locator(`[data-win="nplug:${gainRef}"]`);
console.log('params gain', await pw.locator('.nparam .pname').allInnerTexts());
await pw.locator('.nparam').first().locator('input[type=range]').fill(String(12 / 48));
await page.waitForTimeout(400);
console.log('valor mostrado', await pw.locator('.nparam .pval').first().innerText());
await P(() => { __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await page.waitForTimeout(700);
console.log('en vivo con -12 dB', await level());
await P(() => __pulsar.engine.stop());
await page.screenshot({ path: '/tmp/e1-params.png' });
// interfaz nativa del plugin (ventana del host)
await pw.locator('button', { hasText: 'Abrir interfaz del plugin' }).click();
await page.waitForTimeout(1500);
try { execSync(`import -display ${process.env.DISPLAY} -window root /tmp/e1-screen.png`); console.log('captura de pantalla completa ok'); } catch (e) { console.log('captura falló', e.message); }
console.log('editor abierto', await P((r) => __pulsar.native.useNative.getState().editorOpen[r], gainRef));
// exportación offline: duración, onset y nivel
const r = await P(async () => {
  const p = __pulsar.store.getState().project;
  const b = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
  const x = b.getChannelData(0); const sr = 48000;
  const first = x.findIndex((v) => Math.abs(v) > 1e-4);
  let pk1 = 0, pk2 = 0; for (let i = 0; i < sr * 0.4; i++) pk1 = Math.max(pk1, Math.abs(x[i]));
  const s2 = Math.round(2 * 60 / 120 * sr); for (let i = s2 + 100; i < s2 + sr * 0.4; i++) pk2 = Math.max(pk2, Math.abs(x[i]));
  let zc = 0; const a = 2000, z = 20000; for (let i = a + 1; i < z; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) zc++;
  return { dur: b.duration, first, pk1: +pk1.toFixed(4), pk2: +pk2.toFixed(4), freq: +(zc / 2 / ((z - a) / sr)).toFixed(1) };
});
console.log('render', JSON.stringify(r));
// automatización del parámetro Gain: rampa de -24 dB a +0 dB
await P((r) => { __pulsar.actions.createAutomation(`pl:${r}:0`); const st = __pulsar.store; st.mutate('rampa', (d) => { const a = d.automations[d.automations.length - 1]; a.points = [{ t: 0, v: 0 }, { t: 96 * 4 * 4, v: 0.5 }]; }); st.setState({ mode: 'song' }); }, gainRef);
const ra = await P(async () => {
  const st = __pulsar.store; const p = st.getState().project;
  // el patrón en la playlist
  st.mutate('clip', (d) => { d.clips.push({ id: 'cp', kind: 'pattern', track: 0, start: 0, length: 96 * 16, offset: 0, patternId: d.currentPattern }); });
  const b = await __pulsar.renderProject(st.getState().project, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  const x = b.getChannelData(0); const sr = 48000; const pk = (s, e) => { let m = 0; for (let i = Math.round(s * sr); i < Math.round(e * sr); i++) m = Math.max(m, Math.abs(x[i])); return +m.toFixed(4); };
  return { nota1: pk(0.05, 0.9), nota2: pk(2.05, 2.9) };
});
console.log('automatización (nota2 debe ser más fuerte)', JSON.stringify(ra));
// estado: guardar / abrir restaura el valor del plugin
const st = await P(async (r) => {
  await __pulsar.native.captureStates();
  const io = __pulsar.io; const json = io.serialize(__pulsar.store.getState().project, false);
  const q = await io.deserialize(json);
  const saved = !!q.plugins.find((x) => x.id === r)?.state;
  __pulsar.store.replaceProject(q);
  return saved;
}, gainRef);
await page.waitForTimeout(1500);
await P((r) => __pulsar.store.openPlugin('nplug:' + r), gainRef);
await page.waitForTimeout(1500);
console.log('estado guardado', st, '· tras reabrir, Gain =', await page.locator(`[data-win="nplug:${gainRef}"] .nparam .pval`).first().innerText().catch(() => '?'));
console.log(errs.join('\n') || 'no errors');
await app.close();
