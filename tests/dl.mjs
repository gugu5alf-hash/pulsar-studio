import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
const ctx = await browser.newContext({ acceptDownloads: true });
const page = await ctx.newPage();
page.on('download', (d) => console.log('dl', d.suggestedFilename()));
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(800);
for (const n of ['Melodía ñ.mp3', 'x·y.mp3', 'x · y.mp3', 'Demo - Night Drive.mp3']) {
  await page.evaluate((n) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = n; document.body.appendChild(a); a.click(); a.remove(); }, n);
  await page.waitForTimeout(500);
}
await browser.close();
