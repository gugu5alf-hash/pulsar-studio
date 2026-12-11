import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
console.log(await page.evaluate(() => [...document.querySelectorAll('.topbar > *')].map(e => e.className + ':' + Math.round(e.getBoundingClientRect().width)).join('\n') + '\nscroll ' + document.querySelector('.topbar').scrollWidth));
await browser.close();
