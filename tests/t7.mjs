import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
const P = (f) => page.evaluate(f);
await page.mouse.click(1200, 850);
// teclado como piano + grabación
await P(() => __pulsar.store.setState({ typingKeyboard: true, recording: true }));
await page.keyboard.press('Space');
await page.waitForTimeout(300);
for (const k of ['z', 'c', 'b']) { await page.keyboard.down(k); await page.waitForTimeout(250); await page.keyboard.up(k); await page.waitForTimeout(100); }
await page.keyboard.press('Space');
console.log('recorded', JSON.stringify(await P(() => { const s = __pulsar.store.getState(); return s.project.patterns[0].notes[s.pianoChannel]?.map(n => [n.key, n.start, n.len]); })));
await P(() => __pulsar.store.setState({ typingKeyboard: false, recording: false }));
// automatización desde un knob del channel rack
const kn = page.locator('.rack-row').first().locator('.knob').nth(1);
await kn.click({ button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'Crear clip de automatización' }).click();
await page.waitForTimeout(300);
console.log('autos', JSON.stringify(await P(() => { const p = __pulsar.store.getState().project; return [p.automations.map(a => [a.target, a.points.length]), p.clips.filter(c => c.kind === 'automation').length]; })));
// editar la automatización: clic en el editor
const ed = page.locator('[data-win^="auto:"] .win-body > div').nth(1); const eb = await ed.boundingBox();
await page.mouse.click(eb.x + eb.width * 0.5, eb.y + eb.height * 0.95);
console.log('points', JSON.stringify(await P(() => __pulsar.store.getState().project.automations[0].points)));
// reproducir en modo canción y comprobar que el volumen del canal se automatiza
await P(() => { const s = __pulsar.store; s.mutate('x', d => { d.clips.push({ id: 'c1', kind: 'pattern', track: 1, start: 0, length: 384*4, offset: 0, patternId: d.patterns[0].id }); }); s.setState({ mode: 'song' }); });
await page.keyboard.press('Space');
await page.waitForTimeout(1500);
console.log('automated', await P(() => [...__pulsar.engine.graph.automated]), await P(() => __pulsar.engine.graph.chans.values().next().value.input.gain.value.toFixed(3)));
await page.screenshot({ path: '/tmp/t7.png' });
await page.keyboard.press('Space');
console.log(errs.join('\n') || 'no errors');
await browser.close();
