import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 } });
await ctx.grantPermissions(['midi']);
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
await page.mouse.click(1200, 880);
const P = (f) => page.evaluate(f);
// MIDI Learn en el knob master
const kn = page.locator('.topbar .knob').first();
await kn.click({ button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'MIDI Learn' }).click();
await P(() => __pulsar.injectMidi([0xB0, 21, 100]));
console.log('map', JSON.stringify(await P(() => __pulsar.store.getState().project.midiMap)));
await P(() => __pulsar.injectMidi([0xB0, 21, 64]));
console.log('masterVol after CC64val', await P(() => __pulsar.store.getState().project.masterVol));
// grabar notas por MIDI
await P(() => __pulsar.store.setState({ recording: true }));
await page.keyboard.press('Space');
await page.waitForTimeout(300);
for (const [k, v] of [[60, 100], [64, 50], [67, 127]]) { await P(`__pulsar.injectMidi([0x90, ${k}, ${v}])`); await page.waitForTimeout(200); await P(`__pulsar.injectMidi([0x80, ${k}, 0])`); await page.waitForTimeout(80); }
await page.keyboard.press('Space');
console.log('recorded', JSON.stringify(await P(() => { const s = __pulsar.store.getState(); return s.project.patterns[0].notes[s.pianoChannel]?.map(n => [n.key, n.start, n.len, n.vel.toFixed(2)]); })));
// filtro de canal
await P(() => { const m = window.__midiStore; });
await P(() => __pulsar.store.openWindow('midi'));
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/m1.png' });
// guardar/abrir conserva midiMap (serialize->deserialize)
console.log(errs.join('\n') || 'no errors');
await browser.close();
