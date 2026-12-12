// Niveles de la biblioteca medidos con el motor real (render del proyecto): sonoridad (ponderación K) de C3 G3 C4 G4
// C5 a velocity 100 y retraso del primer sonido tras el inicio de la nota. Uso: node tests/lvl1.mjs [salida.json]
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import fs from 'fs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage();
await page.goto('http://localhost:8765/index.html'); await page.waitForTimeout(1500); await page.mouse.click(600, 600);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready);
const res = await page.evaluate(async () => {
  const idx = await (await fetch('instruments/index.json')).json();
  const out = {};
  const bq = (x, b0, b1, b2, a1, a2) => { const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0; for (let i = 0; i < x.length; i++) { const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; } return y; };
  const kw = (x) => bq(bq(x, 1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), 1, -2, 1, -1.99004745483398, 0.99007225036621);
  for (const e of idx.instruments) {
    const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.bpm = 120; d.masterVol = 1;
    d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 64; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); m.vol = 1; });
    st.replaceProject(d); st.setState({ mode: 'pattern' });
    const id = __pulsar.actions.addChannel('multi', { name: e.name, instrumentId: 'lib:' + e.id });
    const keys = [48, 55, 60, 67, 72];
    st.mutate('n', (q) => { const c = q.channels.find((x) => x.id === id); c.vol = 1; q.patterns.find((x) => x.id === q.currentPattern).notes[id] = keys.map((k, i) => ({ id: 'n' + i, key: k, start: i * 384, len: 192, vel: 100 / 127 })); });
    const b = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0 });
    const sr = b.sampleRate, seg = 2 * sr; // 1 compás = 2 s a 120 BPM; se mide el primer segundo de cada nota
    let e2 = 0, n = 0; const onsets = []; // solo cuentan las notas que el instrumento tiene (los bajos no llegan a C5)
    const chs = [b.getChannelData(0), b.getChannelData(1)].map(kw);
    for (let i = 0; i < keys.length; i++) {
      const s0 = i * seg; let en = 0; for (const c of chs) { let s = 0; for (let j = s0; j < s0 + sr && j < c.length; j++) s += c[j] * c[j]; en += s / sr; }
      const raw = b.getChannelData(0); let j = s0; while (j < s0 + sr && Math.abs(raw[j]) < 0.001) j++;
      if (j < s0 + sr) { e2 += en; n++; onsets.push(Math.round((j - s0) / sr * 1000)); } else onsets.push('-');
    }
    out[e.id] = { lufs: +(-0.691 + 10 * Math.log10(e2 / Math.max(1, n))).toFixed(1), onsetMs: onsets };
  }
  return out;
});
for (const [k, v] of Object.entries(res)) console.log(k.padEnd(20), String(v.lufs).padStart(6), 'LUFS  primer sonido (ms):', v.onsetMs.join(' '));
const L = Object.values(res).map((v) => v.lufs); console.log('rango', Math.min(...L), '…', Math.max(...L), 'dB');
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(res, null, 1));
await browser.close();
