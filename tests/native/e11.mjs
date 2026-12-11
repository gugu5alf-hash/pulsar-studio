// Instrumentos multisample en el motor nativo: carga desde disco, export nativo = web, y reproducción en vivo (JACK).
import { _electron, DAW, ELECTRON, HOST, TMP, NO_DEVICE, launchArgs } from './env.mjs';
import path from 'path';
const app = await _electron.launch({
  executablePath: ELECTRON,
  args: launchArgs(),
  env: { ...process.env, PULSAR_HOST: HOST },
});
app.process().stderr.on('data', (d) => { const s = d.toString(); if (/error/i.test(s)) process.stderr.write('[electron] ' + s); });
const page = await app.firstWindow();
page.on('dialog', (d) => d.dismiss().catch(() => {}));
page.on('requestfailed', (r) => console.log('petición fallida', r.url(), r.failure()?.errorText));
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await page.waitForFunction(() => window.__pulsar, null, { timeout: 60000 }); await page.waitForTimeout(2000);
const P = (f, a) => page.evaluate(f, a);
// sin dispositivo (CI): el transporte usa Web Audio y los renders el motor nativo
await P(async (noDev) => { if (noDev) { __pulsar.nativeEngine.setEngineMode(true); return; } await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); }, NO_DEVICE);
await page.mouse.click(1200, 900);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
const ids = await P(() => __pulsar.instruments.useInstruments.getState().builtin.map((e) => e.id));
console.log('catálogo', ids.length);
const only = process.argv[2] ? process.argv[2].split(',') : ids;
const NOTES = process.argv[3] ? JSON.parse(process.argv[3]) : null;
const res = await P(async ([ids, NOTES]) => {
  const st = __pulsar.store; const out = {};
  for (const id of ids) {
    const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d); st.setState({ mode: 'pattern' });
    const chId = __pulsar.actions.addChannel('multi', { name: id, instrumentId: 'lib:' + id });
    // acorde con velocities distintas + nota repetida (round robin) + nota corta (release)
    st.mutate('n', (q) => { const pat = q.patterns.find((x) => x.id === q.currentPattern); pat.length = 32;
      pat.notes[chId] = NOTES ?? [{ id: 'a', key: 48, start: 0, len: 192, vel: 0.95 }, { id: 'b', key: 55, start: 0, len: 192, vel: 0.6 }, { id: 'c', key: 64, start: 12, len: 180, vel: 0.3 },
        { id: 'd', key: 60, start: 240, len: 48, vel: 0.8 }, { id: 'e', key: 60, start: 300, len: 48, vel: 0.8 }, { id: 'f', key: 72, start: 384, len: 20, vel: 1 }]; });
    const p = st.getState().project;
    const t0 = performance.now();
    let nat;
    try { nat = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 1.5 }); } catch (e) { out[id] = { err: String(e) }; continue; }
    const tn = performance.now() - t0;
    __pulsar.nativeEngine.setEngineMode(false);
    const web = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 1.5 });
    __pulsar.nativeEngine.setEngineMode(true);
    let sab = 0, saa = 0, sbb = 0, dmax = 0, pa = 0, pb = 0;
    for (let c = 0; c < 2; c++) { const a = nat.getChannelData(c), b = web.getChannelData(c); for (let i = 0; i < Math.min(a.length, b.length); i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; dmax = Math.max(dmax, Math.abs(a[i] - b[i])); pa = Math.max(pa, Math.abs(a[i])); pb = Math.max(pb, Math.abs(b[i])); } }
    const seg = []; { const a = nat.getChannelData(0), b = web.getChannelData(0); for (let s0 = 0; s0 + 12000 <= a.length; s0 += 12000) { let x = 0, y = 0, z = 0; for (let i = s0; i < s0 + 12000; i++) { x += a[i] * b[i]; y += a[i] * a[i]; z += b[i] * b[i]; } seg.push(y + z > 1e-6 ? +(x / Math.sqrt(y * z || 1)).toFixed(3) : null); } }
    out[id] = { seg: seg.some((v) => v != null && v < 0.999) ? seg : undefined, corr: +(sab / Math.sqrt(saa * sbb || 1)).toFixed(5), dB: +(10 * Math.log10(saa / (sbb || 1e-30))).toFixed(2), dmax: +dmax.toFixed(4), peakNat: +pa.toFixed(3), peakWeb: +pb.toFixed(3), lens: [nat.length, web.length], msNat: Math.round(tn) };
  }
  return out;
}, [only, NOTES]);
let bad = 0;
for (const [id, r] of Object.entries(res)) { const ok = !r.err && r.corr > 0.999 && Math.abs(r.dB) < 0.1 && r.peakNat > 0.01; if (!ok) bad++; console.log(ok ? 'OK ' : 'MAL', id.padEnd(20), JSON.stringify(r)); }
console.log('export nativo vs web: con problemas', bad, 'de', Object.keys(res).length);
if (NOTES || NO_DEVICE) { console.log(errs.length ? 'errores: ' + errs.slice(0, 5).join(' | ') : 'sin errores'); console.log('RESULTADO', bad === 0 ? 'OK' : 'MAL'); app.process().kill(); process.exit(bad === 0 ? 0 : 1); }
// en vivo: piano de cola por JACK, medidores del canal
const live = await P(async () => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const chId = __pulsar.actions.addChannel('multi', { name: 'piano', instrumentId: 'lib:grand-piano' });
  st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[chId] = [{ id: 'a', key: 60, start: 0, len: 384, vel: 0.9 }, { id: 'b', key: 64, start: 0, len: 384, vel: 0.9 }]; });
  await new Promise((r) => setTimeout(r, 1500)); // carga del instrumento en el motor
  __pulsar.engine.setPosition(0); __pulsar.engine.play();
  let mx = 0; const t = performance.now();
  while (performance.now() - t < 1500) { await new Promise((r) => setTimeout(r, 50)); const m = __pulsar.nativeEngine.useAudioDevice.getState().meters; if (m?.master) mx = Math.max(mx, ...m.master); }
  const m = __pulsar.nativeEngine.useAudioDevice.getState().meters;
  __pulsar.engine.stop();
  return { masterPeak: +mx.toFixed(3), xruns: m?.xruns, load: m?.load };
});
console.log('en vivo', JSON.stringify(live));
console.log(errs.length ? 'errores: ' + errs.slice(0, 5).join(' | ') : 'sin errores');
app.process().kill();
