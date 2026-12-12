// Abre Pulsar Studio para las pruebas de edición durante la reproducción (pr1, pl1):
//   MOTOR=web (por defecto): Chromium con dist servido en :8765, motor Web Audio
//   MOTOR=nativo: la app de escritorio (Electron) con el motor JUCE en el primer dispositivo de audio con salidas
//                 (en Linux: jackd -d dummy; en la CI, los dispositivos virtuales de cada sistema)
export const MOTOR = process.env.MOTOR === 'nativo' ? 'nativo' : 'web';
export async function openPage() {
  const errs = [];
  let page, close;
  if (MOTOR === 'web') {
    const { chromium } = await import('/opt/node22/lib/node_modules/playwright/index.mjs');
    const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
    page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
    close = () => browser.close();
    await page.goto('http://localhost:8765/index.html');
  } else {
    const { _electron, ELECTRON, HOST, launchArgs } = await import('./native/env.mjs');
    const app = await _electron.launch({ executablePath: ELECTRON, args: launchArgs(), env: { ...process.env, PULSAR_HOST: HOST }, timeout: 90000 });
    page = await app.firstWindow();
    close = async () => { try { app.process().kill(); } catch { /* */ } };
  }
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.waitForFunction(() => window.__pulsar, null, { timeout: 60000 });
  await page.waitForTimeout(MOTOR === 'web' ? 800 : 2500);
  await page.mouse.click(1200, 850);
  if (MOTOR === 'nativo') {
    const r = await page.evaluate(async () => {
      const ne = __pulsar.nativeEngine;
      if (!__pulsar.native.useNative.getState().available) return 'motor nativo no disponible';
      const t = (await ne.listDevices()).types.find((x) => x.outputs.length);
      if (!t) return 'sin dispositivo de audio';
      await ne.openDevice({ type: t.name, sampleRate: 48000, bufferSize: 256 });
      __pulsar.engine.setBackend('native');
      await new Promise((r) => setTimeout(r, 800));
      return null;
    });
    if (r) throw new Error(r);
  }
  // pico del master: medidores del motor activo
  await page.evaluate(() => {
    window.__peak = () => {
      const E = __pulsar.engine;
      if (E.backend === 'native') { const m = __pulsar.nativeEngine.useAudioDevice.getState().meters; return m?.master ? Math.max(...m.master) : 0; }
      const s = E.graph?.strip(0); return s ? Math.max(...s.readMeter()) : 0;
    };
  });
  return { page, close, errs };
}
