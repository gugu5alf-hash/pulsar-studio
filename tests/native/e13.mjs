// Canal multisample integrado: Piano Roll (clic en la rejilla), teclado QWERTY grabando en el canal, mixer
// (inserto con efecto), automatización de volumen y pitch bend; render nativo = web; proyecto con instrumento
// ausente (aviso, resto del proyecto intacto); guardar/abrir conserva el instrumento.
import { _electron, DAW, ELECTRON, HOST, TMP, NO_DEVICE, launchArgs } from './env.mjs';
import path from 'path';
const app = await _electron.launch({
  executablePath: ELECTRON,
  args: launchArgs(),
  env: { ...process.env, PULSAR_HOST: HOST, XDG_CONFIG_HOME: path.join(TMP, 'e13cfg') },
});
const page = await app.firstWindow();
const errs = [];
page.on('dialog', (d) => d.dismiss().catch(() => {}));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text()); });
await page.waitForFunction(() => window.__pulsar, null, { timeout: 60000 }); await page.waitForTimeout(2000);
const P = (f, a) => page.evaluate(f, a);
// sin dispositivo (CI): el transporte usa Web Audio y los renders el motor nativo
await P(async (noDev) => { if (noDev) { __pulsar.nativeEngine.setEngineMode(true); return; } await __pulsar.nativeEngine.openDevice({ type: 'JACK', sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); }, NO_DEVICE);
await page.mouse.click(1200, 900);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready, null, { timeout: 20000 });
const R = {};
// proyecto limpio con un canal de piano de cola
const chId = await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const id = __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:grand-piano' });
  st.setState({ pianoChannel: id });
  return id;
});
// 1) Piano Roll: clic en la rejilla añade una nota al canal multisample
await P(() => __pulsar.store.openWindow('pianoRoll'));
await page.waitForTimeout(300);
const grid = page.locator('.grid-canvas').first();
if (await grid.count()) {
  const b = await grid.boundingBox();
  const before = await P((id) => (__pulsar.store.getState().project.patterns.find((x) => x.id === __pulsar.store.getState().project.currentPattern).notes[id] ?? []).length, chId);
  await page.mouse.click(b.x + 40, b.y + 200);
  await page.waitForTimeout(200);
  const after = await P((id) => (__pulsar.store.getState().project.patterns.find((x) => x.id === __pulsar.store.getState().project.currentPattern).notes[id] ?? []).map((n) => [n.key, n.start, n.len]), chId);
  R.pianoRoll = { before, after };
} else R.pianoRoll = 'rejilla no encontrada';
console.log('piano roll', JSON.stringify(R.pianoRoll));
// 2) teclado QWERTY grabando en el canal (Z = do, C = mi, B = sol)
await P(() => __pulsar.store.setState({ typingKeyboard: true, recording: true }));
await page.keyboard.press('Space'); await page.waitForTimeout(300);
for (const k of ['z', 'c', 'b']) { await page.keyboard.down(k); await page.waitForTimeout(250); await page.keyboard.up(k); await page.waitForTimeout(100); }
const liveMeter = await P(() => __pulsar.nativeEngine.useAudioDevice.getState().meters?.master);
await page.keyboard.press('Space');
await P(() => __pulsar.store.setState({ typingKeyboard: false, recording: false }));
R.qwerty = await P((id) => { const p = __pulsar.store.getState().project; return p.patterns.find((x) => x.id === p.currentPattern).notes[id]?.map((n) => [n.key, n.start, n.len, +n.vel.toFixed(2)]); }, chId);
console.log('QWERTY grabado', JSON.stringify(R.qwerty), 'medidor', JSON.stringify(liveMeter));
// 3) mixer + automatización + bend: notas fijas, canal a la pista 3 con un EQ, volumen automatizado, bend automatizado
const setup = await P((id) => {
  const st = __pulsar.store;
  st.mutate('x', (d) => { const c = d.channels.find((x) => x.id === id); c.mixerTrack = 3; c.bendRange = 2;
    const pat = d.patterns.find((x) => x.id === d.currentPattern); pat.length = 64; pat.notes[id] = [{ id: 'a', key: 60, start: 0, len: 384 * 3, vel: 0.9 }, { id: 'b', key: 67, start: 384, len: 384 * 2, vel: 0.7 }];
    d.clips.push({ id: 'pc', kind: 'pattern', track: 0, start: 0, length: 384 * 4, offset: 0, patternId: pat.id }); });
  __pulsar.actions.createAutomation(`ch:${id}:vol`);
  __pulsar.actions.createAutomation(`ch:${id}:bend`);
  st.mutate('y', (d) => { const [av, ab] = d.automations; av.points = [{ t: 0, v: 1 }, { t: 384 * 4, v: 0 }]; ab.points = [{ t: 0, v: 0.5 }, { t: 384, v: 0.5 }, { t: 384 * 2, v: 1 }]; });
  st.setState({ mode: 'song' });
  return st.getState().project.automations.map((a) => a.target);
}, chId);
const fxOk = await P(async () => { __pulsar.actions.setFxSlot(3, 0, 'reverb'); const p = __pulsar.store.getState().project; return p.mixer[3].fx.filter(Boolean).length; });
console.log('automatizaciones', JSON.stringify(setup), 'efectos en pista 3', fxOk);
R.render = await P(async (id) => {
  const st = __pulsar.store; const p = st.getState().project;
  const nat = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 0.5 });
  __pulsar.nativeEngine.setEngineMode(false);
  const web = await __pulsar.renderProject(p, { mode: 'song', sampleRate: 48000, tailSec: 0.5 });
  // pista 3 silenciada: el canal debe desaparecer (está enrutado por la pista 3)
  const q = JSON.parse(JSON.stringify(p)); q.mixer[3].vol = 0;
  const muted = await __pulsar.renderProject(q, { mode: 'song', sampleRate: 48000, tailSec: 0.5 });
  __pulsar.nativeEngine.setEngineMode(true);
  const rms = (b, a, n) => { const x = b.getChannelData(0); let s = 0; for (let i = a; i < a + n; i++) s += x[i] * x[i]; return Math.sqrt(s / n); };
  let sab = 0, saa = 0, sbb = 0; const a = nat.getChannelData(0), b = web.getChannelData(0); for (let i = 0; i < a.length; i++) { sab += a[i] * b[i]; saa += a[i] * a[i]; sbb += b[i] * b[i]; }
  // tono en el segundo 2.5 (bend al máximo = +2 semitonos sobre 60/67): cruces por cero no sirven en un acorde; comparamos con el render sin bend
  return { corr: +(sab / Math.sqrt(saa * sbb)).toFixed(5), dB: +(10 * Math.log10(saa / sbb)).toFixed(2),
    rms: [0.25, 1.25, 2.25, 3.25, 4.25].map((t) => +rms(nat, Math.round(t * 48000), 9600).toFixed(4)), mutedPeak: +muted.getChannelData(0).reduce((m, v) => Math.max(m, Math.abs(v)), 0).toFixed(5) };
}, chId);
console.log('render', JSON.stringify(R.render));
// 4) guardar/abrir: el canal conserva el instrumento
R.roundtrip = await P(async () => { const io = __pulsar.io; const s = io.serialize(__pulsar.store.getState().project); const q = await io.deserialize(s); const c = q.channels.find((x) => x.kind === 'multi'); return { kind: c.kind, inst: c.instrumentId, name: c.instrumentName }; });
console.log('guardar/abrir', JSON.stringify(R.roundtrip));
// 5) instrumento ausente: aviso y el resto del proyecto sigue sonando
R.missing = await P(async () => {
  const st = __pulsar.store; const d = JSON.parse(JSON.stringify(st.getState().project));
  const synth = __pulsar.demoProject().channels.find((c) => c.kind === 'synth');
  d.channels.push({ ...synth, id: 'syn1', mixerTrack: 0 }); d.channels.push({ ...d.channels[0], id: 'gone', name: 'Bajo raro', instrumentId: 'lib:no-existe', instrumentName: 'Bajo de otro equipo', mixerTrack: 0 });
  const pat = d.patterns.find((x) => x.id === d.currentPattern); pat.notes.syn1 = [{ id: 's', key: 72, start: 0, len: 384, vel: 0.8 }]; pat.notes.gone = [{ id: 'g', key: 40, start: 0, len: 384, vel: 0.8 }];
  d.automations = []; d.clips = d.clips.filter((c) => c.kind !== 'automation');
  st.replaceProject(d);
  await new Promise((r) => setTimeout(r, 500));
  const toasts = [...document.querySelectorAll('.toast, [class*=toast]')].map((e) => e.textContent);
  const b = await __pulsar.renderProject(st.getState().project, { mode: 'song', sampleRate: 48000, tailSec: 0.2 });
  let pk = 0; for (const v of b.getChannelData(0)) pk = Math.max(pk, Math.abs(v));
  const p = st.getState().project;
  return { toasts, peak: +pk.toFixed(3), kept: p.channels.map((c) => [c.id, c.kind, c.instrumentId ?? '']) };
});
console.log('instrumento ausente', JSON.stringify(R.missing));
const ok = R.pianoRoll?.after?.length === (R.pianoRoll?.before ?? 0) + 1 && R.qwerty?.length >= 3 && R.render.corr > 0.999 && R.render.mutedPeak < 1e-4 && R.render.rms[0] > R.render.rms[3] && fxOk === 1 && R.roundtrip.inst === 'lib:grand-piano' && R.missing.peak > 0.01 && R.missing.toasts.some((t) => /no instalados/.test(t)) && R.missing.kept.some((c) => c[0] === 'gone');
console.log('RESULTADO', ok ? 'OK' : 'MAL');
process.exitCode = ok ? 0 : 1;
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
app.process().kill();
setTimeout(() => process.exit(process.exitCode ?? 0), 2000); // en Windows matar Electron no cierra la conexión de Playwright
