import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({ executablePath: '/home/user/daw/node_modules/electron/dist/electron', args: ['--no-sandbox', '/home/user/daw'], env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' } });
const page = await app.firstWindow();
await page.waitForTimeout(2500);
const out = await page.evaluate(async () => {
  const res = {};
  { const c = new OfflineAudioContext(1, 48000, 48000); const o = c.createConstantSource(); const g = c.createGain(); const dl = c.createDelay(2); dl.delayTime.setValueAtTime(8192 / 48000, 0); o.connect(dl).connect(c.destination); o.start(0); const b = await c.startRendering(); res.plainDelay = b.getChannelData(0).findIndex((v) => v > 0.5); }
  { const c = new OfflineAudioContext(1, 48000, 48000); const o = c.createConstantSource(); const dl = c.createDelay(2); dl.delayTime.value = 8192 / 48000; o.connect(dl).connect(c.destination); o.start(0); for (let k = 1; k < 10; k++) c.suspend(k * 4096 / 48000).then(() => c.resume()); const b = await c.startRendering(); res.delaySusp = b.getChannelData(0).findIndex((v) => v > 0.5); }
  return res;
});
console.log(JSON.stringify(out));
await app.close();
