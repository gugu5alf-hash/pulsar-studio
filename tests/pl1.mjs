// Playlist (modo canción) con un instrumento multisample: el mismo patrón puesto dos veces suena en los dos clips;
// al borrar los clips (sonando o detenido) deja de sonar, y al volver a reproducir no suena el patrón borrado.
// Web: node tests/pl1.mjs   (dist servido en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD node tests/pl1.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const res = await page.evaluate(async () => {
  const st = __pulsar.store, E = __pulsar.engine;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const peak = () => window.__peak();
  // perfil por ventanas de 100 ms
  const prof = async (ms) => { const out = []; const t0 = performance.now(); while (performance.now() - t0 < ms) { let m = 0; const t1 = performance.now(); while (performance.now() - t1 < 100) { await sleep(10); m = Math.max(m, peak()); } out.push(+m.toFixed(3)); } return out; };
  const out = {};
  for (const inst of ['lib:string-ensemble', 'lib:electric-grand', 'synth']) {
    const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120;
    d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d); st.setState({ mode: 'song' });
    const id = inst === 'synth' ? __pulsar.actions.addChannel('synth') : __pulsar.actions.addChannel('multi', { name: 'X', instrumentId: inst });
    await sleep(inst === 'synth' ? 300 : 3000);
    const patId = st.getState().project.currentPattern;
    // un acorde que dura todo el compás (384 ticks a PPQ 96 = 2 s a 120 bpm), menos un poco
    st.mutate('n', (q) => { const pt = q.patterns.find((x) => x.id === patId); pt.notes[id] = [60, 64, 67].map((k, i) => ({ id: 'n' + i, key: k, start: 0, len: 360, vel: 0.9 })); });
    st.mutate('c', (q) => { q.clips.push({ id: 'c1', kind: 'pattern', track: 0, start: 0, length: 384, offset: 0, patternId: patId }, { id: 'c2', kind: 'pattern', track: 0, start: 384, length: 384, offset: 0, patternId: patId }); });
    // un clip vacío de otro patrón en el compás 4 mantiene la canción en 4 compases (si no, vuelve a empezar al terminar)
    const other = st.getState().project.patterns.find((x) => x.id !== patId).id;
    st.mutate('m', (q) => { q.clips.push({ id: 'm', kind: 'pattern', track: 1, start: 1152, length: 384, offset: 0, patternId: other }); });
    const r = {};
    E.stop(); E.setPosition(0); E.play();
    r.dosClips = await prof(4000); // compás 1 y compás 2: deben sonar los dos
    E.stop(); await sleep(1500);
    // borrar el segundo clip mientras suena el primero: el segundo ya no debe sonar
    E.setPosition(0); E.play(); await sleep(600);
    st.mutate('del', (q) => { q.clips = q.clips.filter((c) => c.id !== 'c2'); });
    r.sinSegundo = await prof(3400);
    E.stop(); await sleep(1500);
    // borrar todos los clips con el transporte detenido y volver a reproducir: silencio
    st.mutate('del', (q) => { q.clips = q.clips.filter((c) => c.id === 'm'); });
    E.setPosition(0); E.play();
    r.sinClips = await prof(2500);
    E.stop(); await sleep(1500);
    // borrar el clip mientras suena: se corta (con su release natural)
    st.mutate('c', (q) => { q.clips.push({ id: 'c3', kind: 'pattern', track: 0, start: 0, length: 384, offset: 0, patternId: patId }); });
    E.setPosition(0); E.play(); await sleep(500);
    st.mutate('del', (q) => { q.clips = q.clips.filter((c) => c.id === 'm'); });
    r.borrarSonando = await prof(2500);
    E.stop(); await sleep(1500);
    out[inst] = r;
  }
  return out;
});
console.log(JSON.stringify(res));
const bad = [];
const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
for (const [k, r] of Object.entries(res)) {
  const a = avg(r.dosClips.slice(3, 15)), b = avg(r.dosClips.slice(23, 35));
  if (!(a > 0.02)) bad.push(`${k}: el primer clip no suena (${a.toFixed(3)})`);
  if (!(b > a * 0.5)) bad.push(`${k}: el segundo clip no suena igual que el primero (${a.toFixed(3)} / ${b.toFixed(3)})`);
  if (Math.max(...r.sinSegundo.slice(27)) > 0.005) bad.push(`${k}: suena el clip borrado`);
  if (Math.max(...r.sinClips) > 0.005) bad.push(`${k}: suena sin clips`);
  if (Math.max(...r.borrarSonando.slice(14)) > 0.005) bad.push(`${k}: sigue sonando tras borrar el clip`);
}
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
console.log('RESULTADO', bad.length ? 'MAL: ' + bad.join('; ') : 'OK');
await close();
process.exit(bad.length ? 1 : 0);
