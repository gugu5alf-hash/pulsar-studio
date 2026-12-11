import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
await page.mouse.click(1200, 900);
const P = (f, a) => page.evaluate(f, a);
await P(() => { const st = __pulsar.store; st.replaceProject(__pulsar.demoProject()); st.setState({ mode: 'song' });
  const s = st.getState(); const w = { ...s.windows }; for (const k of Object.keys(w)) w[k] = { ...w[k], open: k === 'playlist' }; st.setState({ windows: w }); });
await page.waitForTimeout(300);
// 1) UI: mostrar pista de tempo y añadir un punto con clic
await page.locator('[data-win="playlist"] .toolbar button', { hasText: 'BPM' }).click();
await page.waitForTimeout(200);
const lane = page.locator('.tempo-lane');
const lb = await lane.boundingBox();
const ppb = 72; // px por compás (zoom por defecto)
await page.mouse.click(lb.x + ppb * 4 + 2, lb.y + lb.height * 0.75); // compás 5, tempo bajo
await page.waitForTimeout(150);
console.log('tempo pts', JSON.stringify(await P(() => __pulsar.store.getState().project.tempo.map(t => [t.tick, t.bpm, t.ramp]))));
// clic derecho en el punto -> rampa
const pt = page.locator('.tempo-lane .tp circle').nth(1);
await pt.click({ button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'Rampa lineal' }).click();
// segundo punto, instantáneo, vía regla
const rb = await page.locator('[data-win="playlist"] .ruler').boundingBox();
await page.mouse.click(rb.x + ppb * 8 + 3, rb.y + 10, { button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'Cambio de tempo aquí' }).click();
await page.locator('.modal input').fill('140');
await page.keyboard.press('Enter');
// cambio de compás 7/8 en el compás 9 y 3/4 en el 11
await page.mouse.click(rb.x + ppb * 8 + 3, rb.y + 10, { button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'Cambio de compás en el compás 9' }).click();
await page.locator('.modal input').fill('7/8');
await page.keyboard.press('Enter');
await page.waitForTimeout(150);
console.log('tempo pts', JSON.stringify(await P(() => __pulsar.store.getState().project.tempo.map(t => [t.tick, t.bpm, t.ramp]))));
console.log('sigs', JSON.stringify(await P(() => __pulsar.store.getState().project.sigs.map(s => [s.bar, s.num, s.den]))));
console.log('ruler sig labels', await page.locator('.ruler .sig').allInnerTexts());
// 2) coherencia: render offline dura lo que dice el mapa
const r = await P(async () => {
  const p = __pulsar.store.getState().project; const T = __pulsar.tempo;
  const { songLength } = { songLength: null };
  const b = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 44100, tailSec: 0 });
  // integración numérica independiente del mapa (paso de 1 tick)
  let num = 0; for (let k = 0; k < T.barStartTick(p, 8); k++) num += 60 / (96 * T.bpmAt(p, k + 0.5));
  return { bpm0: p.bpm, numeric8bars: num, dur: b.duration, bar9: T.barStartTick(p, 8), bar10: T.barStartTick(p, 9), bbs: T.tickToBBS(p, T.barStartTick(p, 9) + 96), sec8bars: T.ticksToSeconds(p, T.barStartTick(p, 8)) };
});
console.log('render', JSON.stringify(r));
// 3) reproducción en vivo: posición tras ~N segundos según el mapa
const live = await P(async () => {
  const e = __pulsar.engine; const T = __pulsar.tempo; const p = __pulsar.store.getState().project;
  e.setPosition(T.barStartTick(p, 3)); e.play(); const t0 = e.anchors[0].time; const k0 = e.anchors[0].tick;
  await new Promise(r => setTimeout(r, 6000));
  const pos = e.getPosition();
  const t = e.ctx.currentTime - t0 + T.ticksToSeconds(p, k0);
  e.stop();
  return { pos, expectedFromClock: T.secondsToTick(p, t) };
});
console.log('live', JSON.stringify(live));
await P(() => __pulsar.engine.setPosition(__pulsar.tempo.barStartTick(__pulsar.store.getState().project, 9) + 96));
await page.waitForTimeout(100);
console.log('LCD', await page.locator('.lcd').nth(1).innerText(), '|', await page.locator('.lcd.tempo').innerText());
await page.screenshot({ path: '/tmp/t3.png' });
// 4) guardar / cargar conserva el mapa
const rt = await P(async () => {
  const p = __pulsar.store.getState().project; const io = __pulsar.io;
  const q = await io.deserialize(io.serialize(p, false));
  const old = JSON.parse(io.serialize(p, false)); delete old.version; delete old.tempo; delete old.sigs; delete old.midiMap; delete old.plugins;
  const m = await io.deserialize(JSON.stringify(old));
  return { tempo: JSON.stringify(q.tempo) === JSON.stringify(p.tempo), sigs: JSON.stringify(q.sigs) === JSON.stringify(p.sigs), v1: [m.version, m.tempo.length, m.sigs.length, m.clips.length === p.clips.length] };
});
console.log('roundtrip', JSON.stringify(rt));
console.log(errs.join('\n') || 'no errors');
await browser.close();
