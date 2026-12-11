// Importación SFZ y SF2 en la versión web (diálogos reales de archivo), persistencia en IndexedDB, afinación y borrado.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
const toasts = [];
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1500);
await page.mouse.click(1200, 900);
const P = (f, a) => page.evaluate(f, a);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready);
// medición de tono: 3 picos espectrales más fuertes
const measure = async (ref, notes) => P(async ([ref, notes]) => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const chId = __pulsar.actions.addChannel('multi', { name: 'imp', instrumentId: ref });
  const out = [];
  for (const [key, vel] of notes) {
    st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[chId] = [{ id: 'n', key, start: 0, len: 192, vel }]; });
    const b = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
    const x = b.getChannelData(0), y = b.getChannelData(1); const N = 16384, re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[14400 + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    for (let i = 1, j = 0; i < N; i++) { let bb = N >> 1; for (; j & bb; bb >>= 1) j ^= bb; j ^= bb; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
    for (let len = 2; len <= N; len <<= 1) { const a = (-2 * Math.PI) / len; for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) { const c = Math.cos(a * k), s = Math.sin(a * k), h = i + k + len / 2; const xr = re[h] * c - im[h] * s, xi = re[h] * s + im[h] * c; re[h] = re[i + k] - xr; im[h] = im[i + k] - xi; re[i + k] += xr; im[i + k] += xi; } }
    const mag = (i) => re[i] ** 2 + im[i] ** 2; let bi = 3; for (let i = 3; i < N / 4; i++) if (mag(i) > mag(bi)) bi = i;
    const m0 = Math.log(mag(bi - 1)), m1 = Math.log(mag(bi)), m2 = Math.log(mag(bi + 1)); const dd = (m0 - m2) / (2 * (m0 - 2 * m1 + m2));
    let pl = 0, pr = 0; for (let i = 0; i < 48000; i++) { pl = Math.max(pl, Math.abs(x[i])); pr = Math.max(pr, Math.abs(y[i])); }
    out.push({ key, vel, midi: +(69 + 12 * Math.log2(((bi + dd) * 48000) / N / 440)).toFixed(2), peakL: +pl.toFixed(3), peakR: +pr.toFixed(3) });
  }
  return out;
}, [ref, notes]);

// ---------- SFZ: diálogo de carpeta
const fcP = page.waitForEvent('filechooser');
P(() => __pulsar.instrumentsUi.importSfzFlow());
const fc = await fcP; await fc.setFiles('/home/user/tests/sfztest');
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().user.length >= 1, null, { timeout: 20000 });
const sfz = await P(async () => { const u = __pulsar.instruments.useInstruments.getState().user[0]; const def = await __pulsar.instruments.getDef('user:' + u.id); return { entry: u, zones: def.zones.map((z) => ({ s: z.sample, lo: z.lokey, hi: z.hikey, root: z.root, v: [z.lovel, z.hivel], pan: z.pan, a: z.a, r: z.r, cut: z.cutoff, feg: z.fegDepth, fegS: z.fegS, loop: [z.loopStart, z.loopEnd], gain: +z.gain.toFixed(3) })) }; });
console.log('SFZ importado', JSON.stringify(sfz));
const toast1 = await page.locator('.toast, [class*=toast]').allInnerTexts().catch(() => []);
console.log('aviso', JSON.stringify(toast1).slice(0, 300));
const m1 = await measure('user:' + sfz.entry.id, [[57, 0.9], [69, 0.9], [60, 0.3], [64, 0.9]]);
console.log('SFZ tono', JSON.stringify(m1));
// esperado: 57 → A3 (57), 69 → A4 (69), 60 vel baja → A4 suave transpuesto (60), 64 → A4 transpuesto (64); pan −50 → izquierda más fuerte
const okSfz = m1.every((n) => Math.abs(n.midi - n.key) < 0.2) && m1.every((n) => n.peakL > n.peakR);

// ---------- SF2: archivo + diálogo de presets (GeneralUser GS)
const fc2P = page.waitForEvent('filechooser');
P(() => __pulsar.instrumentsUi.importSf2Flow());
const fc2 = await fc2P; await fc2.setFiles('/home/user/libsrc/GeneralUser-GS/GeneralUser-GS.sf2');
await page.waitForSelector('.modal .mt:has-text("Importar SoundFont")', { timeout: 20000 });
await page.fill('.modal input[type=text]', 'Nylon');
await page.locator('.modal label').first().locator('input[type=checkbox]').check();
await page.click('.modal button:has-text("Importar")');
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().user.length >= 2, null, { timeout: 60000 });
const sf2 = await P(() => __pulsar.instruments.useInstruments.getState().user.map((u) => ({ id: u.id, name: u.name, zones: u.zones })));
console.log('SF2 importado', JSON.stringify(sf2));
const sf2ref = 'user:' + sf2[1].id;
const m2 = await measure(sf2ref, [[48, 0.9], [60, 0.9], [72, 0.6]]);
console.log('SF2 tono', JSON.stringify(m2));
const okSf2 = m2.every((n) => Math.abs((((n.midi - n.key) % 12) + 18) % 12 - 6) < 0.3);
// canal añadido automáticamente al importar un único preset
// ---------- persistencia tras recargar
await page.reload(); await page.waitForTimeout(1500); await page.mouse.click(1200, 900);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready);
const after = await P(() => __pulsar.instruments.useInstruments.getState().user.map((u) => u.id));
console.log('tras recargar', JSON.stringify(after));
const m3 = await measure(sf2ref, [[60, 0.9]]);
console.log('tras recargar, tono', JSON.stringify(m3));
// ---------- borrado
await P(async (id) => __pulsar.instruments.removeUserInstrument(id), sfz.entry.id);
const afterDel = await P(() => __pulsar.instruments.useInstruments.getState().user.map((u) => u.id));
await page.reload(); await page.waitForTimeout(1500);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready);
const afterDel2 = await P(() => __pulsar.instruments.useInstruments.getState().user.map((u) => u.id));
console.log('borrado', JSON.stringify({ afterDel, afterDel2 }));
const okPersist = after.length === 2 && Math.abs(m3[0].midi - 60) < 0.3 && afterDel2.length === 1 && afterDel2[0] === sf2[1].id;
console.log(JSON.stringify({ okSfz, okSf2, okPersist }));
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
await browser.close();
