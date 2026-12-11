// Proyecto demo completo: export nativo vs Web Audio; plugins VST3 en proceso en vivo (JACK); previsualización; metrónomo; medidores.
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
await page.mouse.click(1200, 900);
console.log('backend', await P(() => __pulsar.engine.backend));
const res = await P(async () => {
  const st = __pulsar.store; const base = __pulsar.demoProject();
  const cmp = async (p) => { const n = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 1 }); __pulsar.nativeEngine.setEngineMode(false); const w = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 1 }); __pulsar.nativeEngine.setEngineMode(true);
    const a = n.getChannelData(0), b = w.getChannelData(0); let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < Math.min(a.length, b.length); i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; }
    return [+(10 * Math.log10(saa / sbb)).toFixed(2), +(sab / Math.sqrt(saa * sbb)).toFixed(3)]; };
  const out = { chans: base.channels.map((c) => [c.name, c.kind, c.mixerTrack]), mixer: base.mixer.filter((m) => m.fx.some(Boolean) || m.routes.length).map((m) => [m.id, m.routes, m.fx.filter(Boolean).map((f) => f.type)]) };
  const nofx = JSON.parse(JSON.stringify(base)); nofx.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  for (const m of base.mixer) for (let k = 0; k < m.fx.length; k++) { const f = m.fx[k]; if (!f) continue; const q = JSON.parse(JSON.stringify(nofx)); q.mixer.find((x) => x.id === m.id).fx[k] = f; out[`mx${m.id}_${f.type}`] = [...await cmp(q), JSON.stringify(f.params), f.mix]; }
  return out;
});
console.log(JSON.stringify(res, null, 0));
await app.process().kill(); process.exit(0);
