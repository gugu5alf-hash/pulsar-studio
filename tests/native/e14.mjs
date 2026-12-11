// Teclado en pantalla y MIDI con el motor nativo (JACK): suena el instrumento del canal, latencia medida por el motor
// (desde que la interfaz envía la nota hasta el altavoz) con distintos tamaños de búfer, pitch bend en vivo.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({
  executablePath: '/home/user/daw/node_modules/electron/dist/electron',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '/home/user/daw'],
  env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host', XDG_CONFIG_HOME: '/tmp/e14cfg' },
});
const page = await app.firstWindow();
const errs = [];
page.on('dialog', (d) => d.dismiss().catch(() => {}));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text()); });
await page.waitForFunction(() => window.__pulsar, null, { timeout: 30000 }); await page.waitForTimeout(2000);
const P = (f, a) => page.evaluate(f, a);
await page.mouse.click(1200, 900);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
const id = await P(async () => {
  await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native');
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; });
  st.replaceProject(d);
  const id = __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:grand-piano' });
  st.setState({ pianoChannel: id, selectedChannel: id });
  await new Promise((r) => setTimeout(r, 1500));
  return id;
});
const peakDuring = (ms) => P(async (ms) => { let mx = 0; const t = performance.now(); while (performance.now() - t < ms) { await new Promise((r) => setTimeout(r, 35)); const m = __pulsar.nativeEngine.useAudioDevice.getState().meters; if (m?.master) mx = Math.max(mx, ...m.master); } return +mx.toFixed(3); }, ms);
// ratón en el teclado en pantalla
await page.keyboard.press('Alt+KeyK'); await page.waitForSelector('[data-testid=piano-keys]');
const b = await page.locator('[data-testid=piano-keys] [data-key="60"]').boundingBox();
await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.8); await page.mouse.down();
const pkMouse = await peakDuring(400); await page.mouse.up();
const after = await peakDuring(1500).then(() => peakDuring(300));
console.log('ratón → motor nativo', JSON.stringify({ pico: pkMouse, trasSoltar: after }));
// latencia con varios búferes
const res = {};
for (const buf of (process.env.BUFS ? process.env.BUFS.split(',').map(Number) : [64, 128, 256, 512])) {
  const cur = await P(async (buf) => { const c = await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: buf }); return { buf: c.bufferSize, out: c.outputLatency }; }, buf);
  await page.waitForTimeout(500);
  const lats = [];
  for (let i = 0; i < 8; i++) {
    const n0 = await P(() => __pulsar.nativeEngine.useAudioDevice.getState().meters?.noteLatN ?? 0);
    await P(() => __pulsar.injectMidi([0x90, 64, 100]));
    await page.waitForTimeout(120);
    await P(() => __pulsar.injectMidi([0x80, 64, 0]));
    await page.waitForTimeout(80);
    const m = await P(() => __pulsar.nativeEngine.useAudioDevice.getState().meters);
    if (m?.noteLat != null) lats.push([+m.noteLatIpc.toFixed(2), +m.noteLat.toFixed(2)]);
  }
  const ipc = lats.map((x) => x[0]).sort((a, b) => a - b), tot = lats.map((x) => x[1]).sort((a, b) => a - b);
  res[buf] = { dispositivo: cur, n: lats.length, hastaBloque_ms: { mediana: ipc[ipc.length >> 1], max: ipc[ipc.length - 1] }, total_ms: { mediana: tot[tot.length >> 1], max: tot[tot.length - 1] } };
  console.log('búfer', buf, JSON.stringify(res[buf]));
}
// estado visible en Preferencias
const status = await P(async () => { __pulsar.store.openWindow('prefs'); await new Promise((r) => setTimeout(r, 400)); return [...document.querySelectorAll('[data-win="prefs"] .lbl')].map((e) => e.textContent).find((t) => /última nota/.test(t)) ?? null; });
console.log('Preferencias', JSON.stringify(status));
// pitch bend en vivo con la rueda del teclado mientras suena una nota MIDI
await P(() => { __pulsar.store.openWindow('keyboard'); __pulsar.injectMidi([0x90, 69, 100]); });
const wb = await page.locator('[data-testid=bend-wheel]').boundingBox();
await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + 2, { steps: 4 });
const bendLive = await P(() => __pulsar.live.useLive.getState().bend);
await page.mouse.up(); await P(() => __pulsar.injectMidi([0x80, 69, 0]));
const xr = await P(() => __pulsar.nativeEngine.useAudioDevice.getState().meters?.xruns);
const ok = pkMouse > 0.02 && Object.values(res).every((r) => r.n >= 6 && r.total_ms.mediana < 60) && status && bendLive > 0.9;
console.log('bend', bendLive, 'cortes', xr);
console.log('RESULTADO', ok ? 'OK' : 'MAL');
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
app.process().kill();
