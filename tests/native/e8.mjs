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
// 1) demo completo: nativo vs web, por segmentos de 0.5 s (RMS) + correlación
const demo = await P(async () => {
  const st = __pulsar.store; st.replaceProject(__pulsar.demoProject()); st.setState({ mode: 'song' });
  const p = st.getState().project;
  const t0 = performance.now(); const n = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 2 }); const tn = performance.now() - t0;
  __pulsar.nativeEngine.setEngineMode(false);
  const t1 = performance.now(); const w = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 2 }); const tw = performance.now() - t1;
  __pulsar.nativeEngine.setEngineMode(true);
  const a = n.getChannelData(0), b = w.getChannelData(0); const L = Math.min(a.length, b.length);
  let sab = 0, saa = 0, sbb = 0; const seg = 24000; const ratios = [];
  for (let s = 0; s + seg <= L; s += seg) { let ea = 0, eb = 0; for (let i = s; i < s + seg; i++) { ea += a[i] * a[i]; eb += b[i] * b[i]; } if (eb > 1e-6) ratios.push(+(10 * Math.log10(ea / eb)).toFixed(2)); }
  for (let i = 0; i < L; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; }
  const pk = (x) => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); return +m.toFixed(3); };
  const fx = p.mixer.flatMap((m) => m.fx.filter(Boolean).map((f) => f.type));
  return { dur: +(L / 48000).toFixed(1), lenN: a.length, lenW: b.length, corr: +(sab / Math.sqrt(saa * sbb)).toFixed(4), difDbPorSegmento: { min: Math.min(...ratios), max: Math.max(...ratios), mediana: ratios.sort((x, y) => x - y)[ratios.length >> 1] }, peakN: pk(a), peakW: pk(b), msNativo: Math.round(tn), msWeb: Math.round(tw), fx: [...new Set(fx)] };
});
console.log('demo', JSON.stringify(demo));
// 2) reproducción en vivo del demo: medidores de pistas, reloj, cortes
await P(() => { __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await page.waitForTimeout(2500);
const live = await P(() => { const g = __pulsar.engine.graph; const p = __pulsar.store.getState().project; const m = p.mixer.map((t) => [t.id, g.strip(t.id)?.readMeter().map((v) => +v.toFixed(3))]).filter((x) => x[1] && x[1][0] > 0.001); const d = __pulsar.nativeEngine.useAudioDevice.getState(); return { pistasConSenal: m.length, master: m.find((x) => x[0] === 0)?.[1], xruns: d.meters?.xruns, cpu: +(d.meters?.load ?? 0).toFixed(3), pos: __pulsar.store.getState().position }; });
console.log('demo en vivo', JSON.stringify(live));
await P(() => __pulsar.engine.stop());
// 3) plugins VST3 en proceso: instrumento + efecto en vivo y exportado
await P(() => { const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); }); st.replaceProject(d); st.setState({ mode: 'pattern' }); });
await P(() => { const st = __pulsar.store; const s = st.getState(); const w = { ...s.windows }; for (const k of Object.keys(w)) w[k] = { ...w[k], open: k === 'nativeBrowser' }; st.setState({ windows: w }); });
await page.waitForTimeout(300);
const win = page.locator('[data-win="nativeBrowser"]');
await win.locator('input[placeholder="/ruta/a/plugins"]').fill('/home/user/native-build/test-plugins');
await win.locator('input[placeholder="/ruta/a/plugins"]').press('Enter');
await win.locator('button', { hasText: 'Escanear plugins' }).click();
await page.waitForFunction(() => !__pulsar.native.useNative.getState().scanning && __pulsar.native.useNative.getState().list.length > 0, null, { timeout: 60000 });
await win.locator('.nrow', { hasText: 'Pulsar Test Synth' }).dblclick();
await page.waitForTimeout(300);
const setup = await P(() => {
  const st = __pulsar.store; const p = st.getState().project;
  const ch = p.channels.find((c) => c.kind === 'plugin');
  st.mutate('notas', (d) => { const pat = d.patterns.find((x) => x.id === d.currentPattern); pat.notes[ch.id] = [{ id: 'n1', key: 69, start: 0, len: 96 * 8, vel: 1 }]; });
  return { ch: ch.id, track: ch.mixerTrack };
});
await win.locator('select').selectOption(String(setup.track));
await win.locator('.nrow', { hasText: 'Pulsar Test Gain' }).locator('button').click();
console.log('setup', JSON.stringify(setup), JSON.stringify(await P(() => __pulsar.store.getState().project.plugins.map((x) => [x.name, x.kind]))));
await page.waitForTimeout(1500);
let ports = (await new Promise((r) => { const p = spawn('jack_lsp'); let o = ''; p.stdout.on('data', (d) => o += d); p.on('close', () => r(o)); })).split('\n').filter((l) => /^PulsarStudio:out/.test(l));
console.log('puertos', ports);
try { fs.unlinkSync('/tmp/e8.wav'); } catch {}
const rec = spawn('jack_rec', ['-f', '/tmp/e8.wav', '-d', '2', ...ports.slice(0, 2)]);
await page.waitForTimeout(200);
await P(() => { __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await new Promise((r) => rec.on('close', r));
const meters = await P((t) => __pulsar.engine.graph.strip(t)?.readMeter(), setup.track);
await P(() => __pulsar.engine.stop());
const readWav = (f) => { const wav = fs.readFileSync(f); let off = 12; while (off < wav.length) { const id = wav.toString('ascii', off, off + 4); const sz = wav.readUInt32LE(off + 4); if (id === 'data') { off += 8; break; } off += 8 + sz; } const n = (wav.length - off) / 4; const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = wav.readInt16LE(off + i * 4) / 32768; return L; };
const L = readWav('/tmp/e8.wav'); let pk = 0, on = -1; for (let i = 0; i < L.length; i++) { const a = Math.abs(L[i]); pk = Math.max(pk, a); if (on < 0 && a > 0.01) on = i; }
let zc = 0, f = -1, l = -1; for (let i = on + 101; i < Math.min(L.length, on + 30000); i++) if (L[i - 1] < 0 && L[i] >= 0) { zc++; if (f < 0) f = i; l = i; }
console.log('plugin en vivo (JACK)', JSON.stringify({ peak: +pk.toFixed(4), hz: +((zc - 1) / ((l - f) / 48000)).toFixed(1), medidorPista: meters }));
const exp = await P(async () => { const p = __pulsar.store.getState().project; const pk = (b) => { const x = b.getChannelData(0); let m = 0, on = -1; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); m = Math.max(m, a); if (on < 0 && a > 0.001) on = i; } return { peak: +m.toFixed(4), onset: on }; };
  const n = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }); __pulsar.nativeEngine.setEngineMode(false); const w = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0 }); __pulsar.nativeEngine.setEngineMode(true); return { nativo: pk(n), web: pk(w) }; });
console.log('plugin export', JSON.stringify(exp));
// 4) previsualización de nota (teclado) y metrónomo en modo nativo
const pv = await P(async () => { const st = __pulsar.store; const id = st.getState().project.channels[0].id; const stop = __pulsar.engine.previewNote(id, 72, 1); await new Promise((r) => setTimeout(r, 400)); const m = __pulsar.engine.graph.strip(0).readMeter(); stop?.(); await new Promise((r) => setTimeout(r, 600)); const m2 = __pulsar.engine.graph.strip(0).readMeter(); return { conNota: +m[0].toFixed(3), soltada: +m2[0].toFixed(3) }; });
console.log('preview', JSON.stringify(pv));
console.log(errs.join('\n') || 'sin errores');
await app.process().kill(); process.exit(0);
