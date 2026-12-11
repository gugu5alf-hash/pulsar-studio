import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1000);
const r = await page.evaluate(async () => {
  const out = {};
  const base = __pulsar.demoProject();
  const time = async (name, p) => { const t = performance.now(); const b = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 44100, tailSec: 1 }); out[name] = Math.round(performance.now() - t) + 'ms peak ' + __pulsar.peakOf(b).toFixed(2); };
  await time('full', base);
  const noRev = structuredClone(base); noRev.mixer.forEach(m => m.fx = m.fx.map(f => f && f.type === 'reverb' ? null : f)); await time('noReverb', noRev);
  const noFx = structuredClone(base); noFx.mixer.forEach(m => m.fx = m.fx.map(() => null)); await time('noFx', noFx);
  const noSynth = structuredClone(noFx); noSynth.clips = noSynth.clips.filter(c => c.track < 2); await time('drumsOnly', noSynth);
  return out;
});
console.log(r);
await browser.close();
