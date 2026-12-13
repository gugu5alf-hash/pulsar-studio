// Rueda de pitch bend del teclado en pantalla en modo Fijo (por defecto): tras soltarla, las notas que se tocan
// después siguen sonando desplazadas, en cada tipo de instrumento (Tri-Synth, multisample, sampler).
// Se mide el tono real con autocorrelación sobre la salida (motor web). node tests/bend2.mjs (dist en :8765)
import { openPage } from './editrun.mjs';
const { page, close, errs } = await openPage();
const bad = [];
await page.evaluate(() => { localStorage.removeItem('pulsar.kbd.bendhold2'); const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.channels = []; d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); }); st.replaceProject(d); });
const kinds = [['synth', null], ['multi', 'lib:grand-piano'], ['multi', 'lib:string-ensemble'], ['multi', 'lib:tenor-sax']];
const ids = [];
for (const [k, inst] of kinds) ids.push(await page.evaluate(([k, inst]) => k === 'synth' ? __pulsar.actions.addChannel('synth') : __pulsar.actions.addChannel('multi', { name: inst, instrumentId: inst }), [k, inst]));
await page.waitForTimeout(4000);
await page.evaluate(() => __pulsar.store.openWindow('keyboard')); await page.waitForSelector('[data-testid=bend-wheel]');
const pitch = () => page.evaluate(async () => {
  const an = __pulsar.engine.analyser; const sr = __pulsar.engine.ctx.sampleRate; const n = an.fftSize; const b = new Float32Array(n);
  let best = [];
  for (let k = 0; k < 5; k++) {
    await new Promise((r) => setTimeout(r, 60)); an.getFloatTimeDomainData(b);
    // autocorrelación normalizada entre 60 y 1000 Hz
    let bl = 0, bv = -1; for (let lag = Math.floor(sr / 1000); lag < Math.floor(sr / 60); lag++) { let s = 0, e1 = 0, e2 = 0; for (let i = 0; i + lag < n; i++) { s += b[i] * b[i + lag]; e1 += b[i] * b[i]; e2 += b[i + lag] * b[i + lag]; } const c = s / Math.sqrt(e1 * e2 + 1e-12); if (c > bv + 0.02 || (c > 0.9 * bv && lag < bl && false)) { bv = c; bl = lag; } }
    best.push(sr / bl);
  }
  best.sort((a, c) => a - c); return best[2];
});
const wb = await page.locator('[data-testid=bend-wheel]').boundingBox();
for (let i = 0; i < ids.length; i++) {
  const id = ids[i];
  await page.locator('[data-win="keyboard"] select').first().selectOption(id); await page.waitForTimeout(150);
  // nota sin bend
  await page.evaluate(() => __pulsar.live.liveNoteOn('mouse', 57, 0.8)); await page.waitForTimeout(500);
  const f0 = await pitch();
  await page.evaluate(() => __pulsar.live.liveNoteOff('mouse', 57)); await page.waitForTimeout(400);
  // subir la rueda al máximo (+2 st) y soltarla (Fijo)
  await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + 1, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(300);
  const held = await page.evaluate(() => __pulsar.live.useLive.getState().bend);
  await page.evaluate(() => __pulsar.live.liveNoteOn('mouse', 57, 0.8)); await page.waitForTimeout(500);
  const f1 = await pitch();
  await page.evaluate(() => __pulsar.live.liveNoteOff('mouse', 57)); await page.waitForTimeout(400);
  const st = 12 * Math.log2(f1 / f0);
  console.log(kinds[i].join(' '), 'barra', held.toFixed(2), 'f0', f0.toFixed(1), 'f1', f1.toFixed(1), 'semitonos', st.toFixed(2));
  if (held < 0.9) bad.push(`${kinds[i]}: la barra no se quedó (${held})`);
  if (Math.abs(st - 2 * held) > 0.35) bad.push(`${kinds[i]}: la nota tocada después no suena desplazada (${st.toFixed(2)} st, se esperaban ${(2 * held).toFixed(2)})`);
  await page.locator('[data-testid=bend-wheel]').click({ button: 'right' }); await page.waitForTimeout(150);
}
if (errs.length) bad.push(...errs);
await close();
console.log(bad.length ? 'FALLOS:\n' + bad.join('\n') : 'OK pitch bend fijo en todos los tipos de instrumento');
process.exit(bad.length ? 1 : 0);
