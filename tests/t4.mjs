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
// proyecto con un único clip: seno de 440 Hz, 2 s, a 120 BPM
await P(async () => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.bpm = 120; d.tempo = []; d.automations = [];
  st.replaceProject(d); st.setState({ mode: 'song' });
  const ctx = new OfflineAudioContext(1, 88200, 44100); const b = ctx.createBuffer(1, 88200, 44100); const x = b.getChannelData(0);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100);
  const ref = await __pulsar.io.addUserSampleRaw(await __pulsar.encodeWav(b, 24).arrayBuffer(), 'Seno 440', 'audio/wav');
  st.mutate('x', (p) => { p.samples.push(ref); p.clips.push({ id: 'c1', kind: 'audio', track: 0, start: 0, length: 384, offset: 0, sampleId: ref.id }); });
  const s = st.getState(); const w = { ...s.windows }; for (const k of Object.keys(w)) w[k] = { ...w[k], open: k === 'playlist' }; st.setState({ windows: w });
});
await page.waitForTimeout(300);
const analyze = () => P(async () => {
  const b = await __pulsar.renderProject(__pulsar.store.getState().project, { mode: 'song', sampleRate: 44100, tailSec: 1 });
  const x = b.getChannelData(0); const sr = 44100;
  let last = 0; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.02) last = i;
  const len = last / sr;
  const a = Math.floor(len * 0.25 * sr), z = Math.floor(len * 0.75 * sr);
  let zc = 0; for (let i = a + 1; i < z; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) zc++;
  const freq = zc / 2 / ((z - a) / sr);
  // estabilidad de nivel: RMS en ventanas de 50 ms
  const rms = []; for (let i = a; i + 2205 < z; i += 2205) { let s = 0; for (let k = 0; k < 2205; k++) s += x[i + k] ** 2; rms.push(Math.sqrt(s / 2205)); }
  const db = rms.map(v => 20 * Math.log10(v)); const spread = Math.max(...db) - Math.min(...db);
  const c = __pulsar.store.getState().project.clips[0];
  return { len: +len.toFixed(3), freq: +freq.toFixed(1), rmsSpreadDb: +spread.toFixed(2), clipLen: c.length, stretch: c.stretch };
});
console.log('original', JSON.stringify(await analyze()));
// UI: menú del clip -> Propiedades -> modo stretch -> 200 %
await page.locator('.clip .ctitle').first().click({ button: 'right' });
await page.locator('.ctxmenu .mi', { hasText: 'Propiedades / time-stretch' }).click();
await page.waitForTimeout(200);
const win = page.locator('[data-win="clipProps"]');
await win.locator('select').first().selectOption('stretch');
await win.locator('input.num').first().fill('200'); await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
console.log('stretch x2', JSON.stringify(await analyze()));
await win.locator('input.num').first().fill('100'); await page.keyboard.press('Enter');
await win.locator('input.num').nth(1).fill('12'); await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
console.log('pitch +12', JSON.stringify(await analyze()));
await win.locator('input.num').nth(1).fill('-7'); await page.keyboard.press('Enter');
await win.locator('input.num').first().fill('75'); await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
console.log('x0.75 -7st', JSON.stringify(await analyze()));
await win.locator('select').first().selectOption('resample');
await win.locator('input.num').first().fill('200'); await page.keyboard.press('Enter');
await page.waitForTimeout(300);
console.log('resample x2', JSON.stringify(await analyze()));
await page.screenshot({ path: '/tmp/t4a.png' });
// Ctrl+arrastrar borde derecho (modo stretch)
await win.locator('select').first().selectOption('none');
await win.locator('select').first().selectOption('stretch');
await P(() => __pulsar.store.closeWindow('clipProps'));
await page.waitForTimeout(200);
const clip = page.locator('.clip').first(); const cb = await clip.boundingBox();
await page.keyboard.down('Control');
await page.mouse.move(cb.x + cb.width - 2, cb.y + cb.height / 2);
await page.mouse.down(); await page.mouse.move(cb.x + cb.width * 1.5, cb.y + cb.height / 2, { steps: 8 }); await page.mouse.up();
await page.keyboard.up('Control');
await page.waitForTimeout(1500);
console.log('ctrl-drag', JSON.stringify(await analyze()));
// seguir el tempo: sample a 120, proyecto a 150 -> 80 %
await P(() => __pulsar.store.mutate('t', (p) => { p.clips[0].stretch = { mode: 'stretch', ratio: 1, pitch: 0, sampleBpm: 120 }; p.bpm = 150; }));
await page.waitForTimeout(1500);
console.log('sync 120->150', JSON.stringify(await analyze()));
const rt = await P(async () => { const io = __pulsar.io; const p = __pulsar.store.getState().project; const q = await io.deserialize(io.serialize(p, true)); return JSON.stringify(q.clips[0].stretch); });
console.log('roundtrip', rt);
// reproducción en vivo con el clip estirado
const live = await P(async () => { const e = __pulsar.engine; e.setPosition(0); e.play(); await new Promise(r => setTimeout(r, 800)); const a = e.analyser; const b = new Float32Array(2048); a.getFloatTimeDomainData(b); e.stop(); let m = 0; for (const v of b) m = Math.max(m, Math.abs(v)); return m; });
console.log('live level', live);
await page.screenshot({ path: '/tmp/t4b.png' });
console.log(errs.join('\n') || 'no errors');
await browser.close();
