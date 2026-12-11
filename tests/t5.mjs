import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
const saved = [];
page.on('download', async (d) => { const f = '/tmp/exp/' + d.suggestedFilename(); await d.saveAs(f); saved.push(f); });
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
await page.mouse.click(1200, 900);
const P = (f, a) => page.evaluate(f, a);
await P(() => { const st = __pulsar.store; st.replaceProject(__pulsar.demoProject()); st.setState({ mode: 'song' });
  const s = st.getState(); const w = { ...s.windows }; for (const k of Object.keys(w)) w[k] = { ...w[k], open: k === 'export' }; st.setState({ windows: w }); });
await page.waitForTimeout(300);
const win = page.locator('[data-win="export"]');
const sel = (i) => win.locator('select').nth(i);
const run = async (label) => {
  const n = saved.length;
  await win.locator('button.tbtn.on').click();
  for (let i = 0; i < 240 && !(await win.locator('button.tbtn.on').isEnabled()); i++) await page.waitForTimeout(250);
  await page.waitForTimeout(1500);
  console.log(label, '|', await win.locator('div[style*="font-size: 10.5px"]').innerText().catch(() => '?'), '|', saved.slice(n).map(f => f.split('/').pop()).join(', '));
};
// sección "Drop" (entre marcadores) en MP3 320 CBR
await sel(0).selectOption('section');
await sel(1).selectOption({ label: 'Drop' });
await sel(2).selectOption('mp3');
await run('mp3-320 drop');
// MP3 VBR V2
await sel(3).selectOption('vbr'); await sel(4).selectOption('2');
await run('mp3-v2 drop');
// OGG q6 a 48 kHz
await sel(2).selectOption('ogg');
await win.locator('select').filter({ hasText: '44100 Hz' }).selectOption('48000');
await run('ogg-q6 drop 48k');
// WAV 24 canción completa + stems ZIP
await sel(0).selectOption('song');
await sel(1).selectOption('wav');
await win.locator('select').filter({ hasText: '48000 Hz' }).selectOption('44100');
await win.locator('label', { hasText: 'un archivo por pista del mixer' }).locator('input').check();
await page.screenshot({ path: '/tmp/t5.png' });
await run('stems zip wav');
// stems sueltos en OGG
await sel(1).selectOption('ogg');
await win.locator('label', { hasText: 'en un único archivo ZIP' }).locator('input').uncheck();
await run('stems ogg separados');
console.log(errs.join('\n') || 'no errors');
await browser.close();
