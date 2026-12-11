import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1200);
const P = (f) => page.evaluate(f);
// 1) step click
const step = page.locator('.rack-row').first().locator('.step').first();
await step.click();
await page.locator('.rack-row').first().locator('.step').nth(4).click();
await page.locator('.rack-row').first().locator('.step').nth(8).click();
await page.locator('.rack-row').nth(1).locator('.step').nth(4).click();
console.log('steps on:', await P(() => { const s = __pulsar.store.getState().project; const pat = s.patterns[0]; return pat.steps[s.channels[0].id].filter(x=>x.on).length; }));
// 2) play
await page.keyboard.press('Space');
await page.waitForTimeout(1200);
console.log('playing:', await P(() => [__pulsar.engine.playing, __pulsar.engine.getPosition().toFixed(0), __pulsar.engine.ctx.state]));
let lvl = await P(() => { const a = __pulsar.engine.analyser; const b = new Float32Array(2048); let m = 0; for (let k=0;k<1;k++){a.getFloatTimeDomainData(b); for (const v of b) m = Math.max(m, Math.abs(v));} return m; });
console.log('master level:', lvl);
await page.screenshot({ path: '/tmp/t1a.png' });
await page.keyboard.press('Space');
// 3) undo of steps
await P(() => { __pulsar.store.undo(); });
console.log('after undo steps:', await P(() => { const s = __pulsar.store.getState().project; return s.patterns[0].steps[s.channels[1].id].filter(x=>x.on).length; }));
// 4) demo + song mode
await P(() => { __pulsar.engine.stop(); __pulsar.store.replaceProject(__pulsar.demoProject()); __pulsar.store.setState({ mode: 'song' }); __pulsar.store.openWindow('mixer'); });
await page.waitForTimeout(300);
await page.keyboard.press('Space');
await page.waitForTimeout(2500);
lvl = await P(() => { const a = __pulsar.engine.analyser; const b = new Float32Array(2048); a.getFloatTimeDomainData(b); let m = 0; for (const v of b) m = Math.max(m, Math.abs(v)); return m; });
console.log('demo playing level:', lvl, 'pos', await P(() => __pulsar.engine.getPosition()));
await page.screenshot({ path: '/tmp/t1b.png' });
await page.keyboard.press('Space');
// 5) export render
const r = await P(async () => { const t = performance.now(); const b = await __pulsar.renderProject(__pulsar.store.getState().project, { mode: 'song', sampleRate: 44100, tailSec: 1 }); return [b.duration, __pulsar.peakOf(b), performance.now() - t]; });
console.log('render:', r);
console.log(errs.join('\n') || 'no errors');
await browser.close();
