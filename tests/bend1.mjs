// Pitch bend por patrón (carril del Piano Roll): solo afecta al patrón que lo tiene. Render del motor activo:
//  - canción: A (bend +1 = +2 st) y luego B (sin bend) con la misma nota → A dos semitonos por encima de B;
//  - modo patrón: B solo sin bend; un clip de A cortado a la mitad devuelve el canal al centro;
//  - rampa de 0 a +1 a lo largo del patrón: la altura sube;
//  - al parar la reproducción el canal vuelve a su bend; dibujar en el carril crea puntos y Ctrl+Z los quita.
// Web: node tests/bend1.mjs (dist en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD node tests/bend1.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const R = {}; const check = (name, cond, info) => { R[name] = cond ? 'OK' : 'MAL'; console.log((cond ? 'OK ' : 'MAL'), name, info !== undefined ? JSON.stringify(info) : ''); };
const res = await page.evaluate(async () => {
  const st = __pulsar.store;
  const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120; d.markers = [];
  d.patterns = d.patterns.slice(0, 2); d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; delete pt.bend; }); d.currentPattern = d.patterns[0].id;
  d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d);
  const ch = __pulsar.actions.addChannel('synth');
  const [A, B] = st.getState().project.patterns.map((x) => x.id);
  st.mutate('notas', (q) => {
    const c = q.channels.find((x) => x.id === ch); c.synth.osc = c.synth.osc?.map((o, i) => ({ ...o, vol: i ? 0 : o.vol, detune: 0, octave: 0, wave: 'sine' })) ?? c.synth.osc;
    for (const pt of q.patterns) pt.notes[ch] = [{ id: 'n' + pt.id, key: 69, start: 0, len: 384, vel: 0.8 }];
    q.patterns[0].bend = { [ch]: [{ t: 0, v: 1 }] };
    q.clips = [{ id: 'cA', kind: 'pattern', track: 0, start: 0, length: 384, offset: 0, patternId: A }, { id: 'cB', kind: 'pattern', track: 0, start: 384, length: 384, offset: 0, patternId: B }];
  });
  // altura (Hz) entre s0 y s1 segundos: autocorrelación en 200–1000 Hz
  const pitch = (buf, s0, s1) => {
    const sr = buf.sampleRate, x = buf.getChannelData(0).subarray(Math.round(s0 * sr), Math.round(s1 * sr));
    let best = 0, bl = 0; for (let lag = Math.floor(sr / 1000); lag < sr / 200; lag++) { let s = 0; for (let i = 0; i + lag < x.length; i += 2) s += x[i] * x[i + lag]; if (s > best) { best = s; bl = lag; } }
    // interpolación parabólica
    const ac = (l) => { let s = 0; for (let i = 0; i + l < x.length; i += 2) s += x[i] * x[i + l]; return s; };
    const a = ac(bl - 1), b = ac(bl), c = ac(bl + 1); const sh = (a - c) / (2 * (a - 2 * b + c) || 1);
    return +(sr / (bl + sh)).toFixed(1);
  };
  const r = {};
  const song = await __pulsar.renderProject(st.getState().project, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  r.cancionA = pitch(song, 0.3, 1.6); r.cancionB = pitch(song, 2.3, 3.6);
  st.setState({ mode: 'pattern' }); st.mutate('B', (q) => { q.currentPattern = B; });
  const pb = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0 });
  r.patronB = pitch(pb, 0.3, 1.6);
  st.mutate('A', (q) => { q.currentPattern = A; });
  const pa = await __pulsar.renderProject(st.getState().project, { mode: 'pattern', sampleRate: 48000, tailSec: 0 });
  r.patronA = pitch(pa, 0.3, 1.6);
  // clip de A cortado a la mitad del compás, nota de B empieza justo después (misma pista, otro clip)
  st.mutate('corte', (q) => { q.clips[0].length = 192; q.patterns[1].notes[ch][0].start = 0; q.clips[1].start = 192; });
  const cut = await __pulsar.renderProject(st.getState().project, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  r.trasCorte = pitch(cut, 1.2, 2.6);
  // rampa
  st.mutate('rampa', (q) => { q.patterns[0].bend[ch] = [{ t: 0, v: 0 }, { t: 384, v: 1 }]; q.clips = [{ id: 'cA', kind: 'pattern', track: 0, start: 0, length: 384, offset: 0, patternId: A }]; });
  const ramp = await __pulsar.renderProject(st.getState().project, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  r.rampa = [pitch(ramp, 0.05, 0.35), pitch(ramp, 0.85, 1.15), pitch(ramp, 1.65, 1.95)];
  return { r, ch, A };
});
const { r } = res;
console.log(JSON.stringify(r));
const near = (f, hz, c = 8) => Math.abs(1200 * Math.log2(f / hz)) < c;
const up = (f) => f * Math.pow(2, 2 / 12);
check('canción: el patrón A suena con su bend (+2 st sobre B)', near(r.cancionA, up(r.cancionB)), r.cancionA);
check('canción: el patrón B (sin bend) suena como la nota sin bend (220 Hz: tecla 69)', near(r.cancionB, 220), r.cancionB);
check('modo patrón: B sin bend, A con bend', near(r.patronB, 220) && near(r.patronA, up(220)), [r.patronB, r.patronA]);
check('clip de A cortado a la mitad: B vuelve al centro', near(r.trasCorte, 220), r.trasCorte);
check('rampa 0 → +1: la altura sube', r.rampa[0] < r.rampa[1] && r.rampa[1] < r.rampa[2] && near(r.rampa[0], 220, 40) && near(r.rampa[2], up(220), 40), r.rampa);

// reproducción en vivo: al parar, el canal vuelve al centro
const live = await page.evaluate(async ({ ch }) => {
  const st = __pulsar.store, E = __pulsar.engine;
  st.setState({ mode: 'song' }); E.play(); await new Promise((r) => setTimeout(r, 700));
  const g = E.graph; const during = g.chans?.get(ch)?.bendNorm;
  E.stop(); await new Promise((r) => setTimeout(r, 200));
  return { during, after: g.chans?.get(ch)?.bendNorm, native: E.backend === 'native' };
}, res);
if (live.native) console.log('(motor nativo: el bend en vivo lo lleva pulsar-host; se comprueba en el render)');
else check('en vivo: suena con bend y al parar vuelve al centro', live.during > 0.1 && live.after === 0, live);

// carril en el Piano Roll: dibujar, quitar con clic derecho, deshacer
await page.evaluate(({ A }) => { const st = __pulsar.store; st.mutate('x', (q) => { q.currentPattern = q.patterns[1].id; }); st.openWindow('pianoRoll', true); }, res);
await page.waitForTimeout(400);
await page.locator('[data-testid=pr-lane]').selectOption('bend'); await page.waitForTimeout(200);
const box = await page.locator('[data-testid=bend-lane]').boundingBox();
const pts = () => page.evaluate(({ ch }) => { const p = __pulsar.store.getState().project; const pt = p.patterns.find((x) => x.id === p.currentPattern); return pt.bend?.[ch] ?? []; }, res);
await page.mouse.move(box.x + 30, box.y + 8); await page.mouse.down(); await page.mouse.move(box.x + 200, box.y + 8, { steps: 10 }); await page.mouse.up(); await page.waitForTimeout(150);
const drawn = await pts();
check('dibujar en el carril crea puntos en este patrón (valor alto)', drawn.length >= 3 && drawn.every((q) => q.v > 0.6), drawn.length);
const otherPat = await page.evaluate(({ A, ch }) => __pulsar.store.getState().project.patterns.find((x) => x.id === A).bend[ch].length, res);
check('el otro patrón conserva su propio carril', otherPat === 2, otherPat);
await page.mouse.click(box.x + 100, box.y + 30, { button: 'right' }); await page.waitForTimeout(100);
const erased = await pts();
check('clic derecho borra el punto', erased.length === drawn.length - 1, [drawn.length, erased.length]);
await page.keyboard.press('Control+KeyZ'); await page.keyboard.press('Control+KeyZ'); await page.waitForTimeout(150);
check('Ctrl+Z deshace el dibujo', (await pts()).length === 0);
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
const ok = Object.values(R).filter((x) => x === 'OK').length;
console.log(`RESUMEN ${ok} de ${Object.keys(R).length}`);
await close();
process.exit(ok === Object.keys(R).length && !errs.length ? 0 : 1);
