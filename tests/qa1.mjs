// Fallos encontrados en la revisión manual (dic. 2026):
//  1. «Clonar canal» (menú del canal / Alt+C) no hacía nada: structuredClone sobre un borrador de immer fallaba
//  2. un clic que no cambia nada (knob, tempo, seleccionar una nota) dejaba un paso vacío en el historial:
//     Ctrl+Z parecía no hacer nada, y además se perdía lo que había para rehacer
// node tests/qa1.mjs   (dist servido en :8765)
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(m.text()); });
await page.goto('http://localhost:8765/index.html');
await page.waitForFunction(() => window.__pulsar); await page.waitForTimeout(800);
await page.mouse.click(1500, 930);
const bad = [];
const P = (f, a) => page.evaluate(f, a);
const S = () => P(() => { const s = __pulsar.store.getState(); const p = s.project; const pt = p.patterns.find((x) => x.id === p.currentPattern);
  return { ch: p.channels.map((c) => c.name), kick: (pt.steps[p.channels[0].id] ?? []).map((x) => (x.on ? 1 : 0)).join(''), fut: s.future.length, past: s.past.length }; });
const row = page.locator('.rack-row').first();
// 1. clonar canal desde el menú, con steps
await row.locator('.step[data-i="0"]').click(); await row.locator('.step[data-i="4"]').click();
await row.locator('.chname').click({ button: 'right' }); await page.waitForTimeout(150);
await page.locator('.ctxmenu .mi', { hasText: 'Clonar canal' }).click(); await page.waitForTimeout(200);
let s = await S();
const clone = await P(() => { const p = __pulsar.store.getState().project; const pt = p.patterns[0]; const c = p.channels[1]; return { name: c.name, steps: (pt.steps[c.id] ?? []).map((x) => (x.on ? 1 : 0)).join('') }; });
if (s.ch.length !== 5 || clone.name !== 'Kick #2') bad.push('clonar canal (menú): ' + JSON.stringify(s.ch));
if (!clone.steps.startsWith('10001')) bad.push('el clon no copia los steps: ' + clone.steps);
// Alt+C con el canal seleccionado
await page.keyboard.press('Alt+c'); await page.waitForTimeout(150);
if ((await S()).ch.length !== 6) bad.push('Alt+C no clona');
await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
if ((await S()).ch.length !== 4) bad.push('deshacer el clonado: ' + JSON.stringify((await S()).ch));
// 2. clics sin cambios y Ctrl+Z
await P(() => __pulsar.store.openWindow('channelRack'));
await row.locator('.knob').nth(1).click(); await page.locator('.lcd.tempo').click(); await page.locator('.lcd.tempo').click();
await page.keyboard.press('Control+z');
s = await S();
if (s.kick !== '1000000000000000') bad.push('Ctrl+Z tras clics sin cambios no deshizo el último step: ' + s.kick);
// el clic sin cambios no borra lo que hay para rehacer
await row.locator('.knob').nth(1).click();
s = await S();
if (s.fut < 1) bad.push('un clic sin cambios borró el rehacer');
await page.keyboard.press('Control+y');
if ((await S()).kick !== '1000100000000000') bad.push('rehacer tras un clic sin cambios: ' + (await S()).kick);
// un cambio real tras deshacer sí borra el rehacer (gesto que cambia algo)
await page.keyboard.press('Control+z');
await row.locator('.step[data-i="8"]').click();
s = await S();
if (s.fut !== 0) bad.push('un cambio real tras deshacer debería borrar el rehacer');
if (s.kick !== '1000000010000000') bad.push('steps tras el cambio: ' + s.kick);
// historial: no muestra el paso vacío
await row.locator('.knob').nth(1).click();
await P(() => __pulsar.store.openWindow('history')); await page.waitForTimeout(200);
const hist = await page.locator('.win[data-win="history"] .li').allInnerTexts();
if (hist.some((h) => /volumen/.test(h))) bad.push('el historial muestra un paso sin cambios: ' + hist.join(' | '));
// 3. tras reiniciar con ventanas guardadas muy arriba (z alto), abrir una ventana la pone al frente
await page.evaluate(() => { const l = JSON.parse(localStorage.getItem('pulsar.layout.v1') || '{}'); l.pianoRoll = { ...(l.pianoRoll || { x: 300, y: 80, w: 900, h: 500, max: false }), open: true, z: 80 }; localStorage.setItem('pulsar.layout.v1', JSON.stringify(l)); });
await page.reload(); await page.waitForFunction(() => window.__pulsar); await page.waitForTimeout(800);
const zs = await page.evaluate(() => { const st = __pulsar.store; st.openWindow('channelRack'); const w = st.getState().windows; return [w.channelRack.z, w.pianoRoll.z]; });
if (!(zs[0] > zs[1])) bad.push('tras reiniciar, abrir el Channel Rack no lo pone delante del Piano Roll: z ' + zs.join(' / '));
if (errs.length) bad.push(...errs);
await browser.close();
console.log(bad.length ? 'FALLOS:\n' + bad.join('\n') : 'OK clonar canal e historial sin pasos vacíos');
process.exit(bad.length ? 1 : 0);
