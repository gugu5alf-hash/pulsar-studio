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
    const on = (x) => { for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.0005) return i; return -1; }; let best = [0, -2]; for (let lag = -400; lag <= 400; lag++) { let s2 = 0; for (let i = 1000; i < 60000; i++) s2 += a[i] * (b[i + lag] ?? 0); if (s2 > best[1]) best = [lag, s2]; } return [+(10 * Math.log10(saa / sbb)).toFixed(2), +(sab / Math.sqrt(saa * sbb)).toFixed(3), on(a), on(b), best[0]]; };
  const out = { bpm: base.bpm };
  const reese = base.channels.find((c) => c.name === 'Reese Bass'); out.reese = reese.synth;
  const mk = (fn) => { const q = JSON.parse(JSON.stringify(base)); q.mixer.forEach((m) => { m.fx = m.fx.map(() => null); }); q.clips = q.clips.filter((c) => c.kind === 'pattern').slice(0, 0); q.automations = []; q.channels = q.channels.filter((c) => c.name === 'Reese Bass' || c.name === 'Hat'); q.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); fn(q); q.clips.push({ id: 'c1', kind: 'pattern', track: 1, start: 0, length: 384, offset: 0, patternId: q.patterns[0].id }); return q; };
  const R = (q) => q.channels.find((c) => c.name === 'Reese Bass'), H = (q) => q.channels.find((c) => c.name === 'Hat');
  out.sawSolo = await cmp(mk((q) => { const c = R(q); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'sawtooth', level: i ? 0 : 1, fine: 0, coarse: 0 })); c.synth.cutoff = 20000; c.synth.filterEnv = 0; c.synth.glide = 0; q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 192, vel: 1 }]; H(q).mute = true; }));
  out.sqSolo = await cmp(mk((q) => { const c = R(q); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'square', level: i ? 0 : 1, fine: 0, coarse: 0 })); c.synth.cutoff = 20000; c.synth.filterEnv = 0; c.synth.glide = 0; q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 192, vel: 1 }]; H(q).mute = true; }));
  out.triSolo = await cmp(mk((q) => { const c = R(q); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'triangle', level: i ? 0 : 1, fine: 0, coarse: 0 })); c.synth.cutoff = 20000; c.synth.filterEnv = 0; c.synth.glide = 0; q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 192, vel: 1 }]; H(q).mute = true; }));
  out.reeseNota = await cmp(mk((q) => { const c = R(q); q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 192, vel: 1 }]; H(q).mute = true; }));
  out.reeseSinFiltroEnv = await cmp(mk((q) => { const c = R(q); c.synth.filterEnv = 0; q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 192, vel: 1 }]; H(q).mute = true; }));
  out.hatT0 = await cmp(mk((q) => { q.patterns[0].steps[H(q).id] = Array.from({length:16},(_, i) => ({ on: i === 0, vel: 0.8 })); R(q).mute = true; }));
  out.hatPaso3 = await cmp(mk((q) => { q.patterns[0].steps[H(q).id] = Array.from({length:16},(_, i) => ({ on: i === 3, vel: 0.8 })); R(q).mute = true; }));
  out.reeseGlide = await cmp(mk((q) => { const c = R(q); q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 0, len: 96, vel: 1 }, { id: 'b', key: 52, start: 96, len: 96, vel: 1 }]; H(q).mute = true; }));
  out.reeseFrac = await cmp(mk((q) => { const c = R(q); c.synth.glide = 0; q.patterns[0].notes[c.id] = [{ id: 'a', key: 45, start: 24 * 3, len: 96, vel: 1 }]; H(q).mute = true; }));
  out.hatSteps = JSON.stringify(base.patterns[0].steps[base.channels.find((c) => c.name === 'Hat').id]).slice(0, 80);
  return out;
});
console.log(JSON.stringify(res, null, 0));
await app.process().kill(); process.exit(0);
