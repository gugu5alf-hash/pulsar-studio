// Instrumentos multisample (versión web): catálogo, carga, afinación de cada instrumento (notas en todo el rango),
// capas de velocity, release al soltar, integración con Piano Roll / mixer / automatización.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1500);
await page.mouse.click(1200, 900);
const P = (f, a) => page.evaluate(f, a);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
const cat = await P(() => { const s = __pulsar.instruments.useInstruments.getState(); return { n: s.builtin.length, err: s.error, ids: s.builtin.map((e) => e.id) }; });
console.log('catálogo', cat.n, cat.err || 'ok');
const res = await P(async (ids) => {
  const st = __pulsar.store; const out = {};
  const yin = (x, sr, from) => { const W = 4096; const maxT = 1700; const d = new Float64Array(maxT); for (let t = 1; t < maxT; t++) { let s = 0; for (let i = 0; i < W; i++) { const v = x[from + i] - x[from + i + t]; s += v * v; } d[t] = s; } let run = 0; const c = new Float64Array(maxT); c[0] = 1; for (let t = 1; t < maxT; t++) { run += d[t]; c[t] = (d[t] * t) / (run || 1); } for (let t = 8; t < maxT - 1; t++) if (c[t] < 0.2) { while (t + 1 < maxT && c[t + 1] < c[t]) t++; const a = c[t - 1], b = c[t], e = c[t + 1]; const sh = (a - e) / (2 * (a - 2 * b + e) || 1); return 69 + 12 * Math.log2(sr / (t + sh) / 440); } return null; };
  // segunda opinión: pico más fuerte del espectro (FFT radix-2 de 32768 puntos con ventana de Hann)
  const fftPeak = (x, sr, from) => {
    const N = 32768, re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = (x[from + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; } }
    for (let len = 2; len <= N; len <<= 1) { const a = (-2 * Math.PI) / len; for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) { const c = Math.cos(a * k), s = Math.sin(a * k); const xr = re[i + k + len / 2] * c - im[i + k + len / 2] * s, xi = re[i + k + len / 2] * s + im[i + k + len / 2] * c; re[i + k + len / 2] = re[i + k] - xr; im[i + k + len / 2] = im[i + k] - xi; re[i + k] += xr; im[i + k] += xi; } }
    // los 3 picos locales más fuertes (un contrabajo en pizzicato agudo tiene la resonancia del cuerpo por encima de la fundamental)
    const mag = (i) => re[i] * re[i] + im[i] * im[i]; const lo = Math.ceil((25 * N) / sr), pk = [];
    for (let i = lo; i < N / 4; i++) if (mag(i) > mag(i - 1) && mag(i) >= mag(i + 1)) pk.push(i);
    pk.sort((a, b) => mag(b) - mag(a));
    return pk.slice(0, 3).map((bi) => { const m0 = Math.log(mag(bi - 1) + 1e-30), m1 = Math.log(mag(bi) + 1e-30), m2 = Math.log(mag(bi + 1) + 1e-30); const d = (m0 - m2) / (2 * (m0 - 2 * m1 + m2) || 1); return +(69 + 12 * Math.log2((((bi + d) * sr) / N) / 440)).toFixed(2); });
  };
  for (const id of ids) {
    const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d); st.setState({ mode: 'pattern' });
    const ref = 'lib:' + id;
    const def = await __pulsar.instruments.getDef(ref);
    const keys = [...new Set(def.zones.map((z) => Math.round((z.lokey + z.hikey) / 2)))].sort((a, b) => a - b);
    const lo = Math.max(36, keys[0]), hi = Math.min(96, keys[keys.length - 1]);
    const inR = keys.filter((k) => k >= lo && k <= hi); const pick = [lo, inR[Math.floor(inR.length / 2)] ?? Math.round((lo + hi) / 2), hi];
    const chId = __pulsar.actions.addChannel('multi', { name: id, instrumentId: ref });
    // cada tecla elegida se renderiza por separado (una nota de 1,5 s, velocity 0.9) para que la cola de la
    // nota anterior no contamine la medida
    const t0 = performance.now(); const spb = 2 * 48000; let x;
    const lvl = (a, n) => { let s = 0; for (let j = a; j < a + n; j++) s += x[j] * x[j]; return Math.sqrt(s / n); };
    const got = [];
    for (const k of pick) {
      st.mutate('n', (q) => { const pat = q.patterns.find((x) => x.id === q.currentPattern); pat.length = 16; pat.notes[chId] = [{ id: 'n', key: k, start: 0, len: 288, vel: 0.9 }]; });
      const b = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 1 });
      x = b.getChannelData(0);
      const m = yin(x, 48000, 12000); let pk = 0; for (let j = 0; j < spb; j++) pk = Math.max(pk, Math.abs(x[j]));
      got.push({ key: k, midi: m == null ? null : +m.toFixed(2), fft: fftPeak(x, 48000, 12000), fftEarly: fftPeak(x, 48000, 2400), pk: +pk.toFixed(3) });
    }
    // referencia: el tono de la propia muestra de la zona, desplazado por (tecla − raíz) + tune
    const ac = new OfflineAudioContext(1, 1, 48000);
    for (const g of got) {
      const z = def.zones.find((z) => g.key >= z.lokey && g.key <= z.hikey && 115 >= z.lovel && 115 <= z.hivel && (!z.seqPosition || z.seqPosition === 1));
      if (!z) continue;
      const ab = await (await fetch(__pulsar.instruments.sampleUrl(ref, z.sample))).arrayBuffer();
      const sb = await ac.decodeAudioData(ab); const sx = sb.getChannelData(0);
      const sm = sx.length > 12000 + 4096 + 1700 ? yin(sx, sb.sampleRate, 12000) : null;
      if (sm != null) g.ref = +(sm + (g.key - z.root) * (z.keyTrack ?? 100) / 100 + (z.tune ?? 0) / 100).toFixed(2);
    }
    out[id] = { zonas: def.zones.length, lic: def.license, notas: got, rmsSost: +lvl(30000, 4800).toFixed(4), rmsTrasSoltar: +lvl(72000 + 0.6 * 48000, 4800).toFixed(5), ms: Math.round(performance.now() - t0) };
  }
  return out;
}, cat.ids);
let bad = 0;
for (const [id, r] of Object.entries(res)) {
  const tun = r.notas.map((n) => n.midi == null ? '?' : (n.midi - n.key).toFixed(2));
  const vsRef = r.notas.map((n) => n.midi == null || n.ref == null ? '?' : (n.midi - n.ref).toFixed(2));
  // el reproductor es correcto si lo que suena coincide con la muestra transpuesta (mismo detector); la desafinación
  // frente a la tecla se informa aparte (incluye vibrato/coros de la grabación original)
  const ok = r.notas.every((n) => n.pk > 0.005) && r.notas.every((n) => (n.midi != null && n.ref != null && Math.abs(n.midi - n.ref) < 0.3) || (n.midi != null && n.ref == null && Math.abs(n.midi - n.key - Math.round((n.midi - n.key) / 12) * 12) < 0.35) || [...n.fft, ...n.fftEarly].some((f) => Math.abs(((f - n.key) % 12 + 18) % 12 - 6) < 0.35)); // los sonidos punteados cortos se miden también a los 50 ms
  if (!ok) bad++;
  console.log(`${ok ? 'OK ' : 'MAL'} ${id.padEnd(20)} zonas ${String(r.zonas).padStart(3)} ${r.lic.padEnd(18)} tecla ${tun.join(' / ')} | vs muestra ${vsRef.join(' / ')} | fft ${r.notas.map((n) => (n.fft[0] - n.key).toFixed(2)).join(' / ')} picos ${r.notas.map((n) => n.pk).join('/')} sost ${r.rmsSost} tras soltar ${r.rmsTrasSoltar} (${r.ms} ms)`);
}
console.log('instrumentos con problemas:', bad);
console.log(errs.join('\n') || 'sin errores');
await browser.close();
