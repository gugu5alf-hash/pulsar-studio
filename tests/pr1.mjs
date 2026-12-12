// Piano Roll durante la reproducción: borrar, acortar o mover una nota que ya suena la corta al momento; tras
// muchas ediciones seguidas, las notas siguen sonando y al borrarlas todas hay silencio (sin notas colgadas).
// Web: node tests/pr1.mjs   (dist servido en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD node tests/pr1.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const P = (f, a) => page.evaluate(f, a);
const res = await P(async () => {
  const st = __pulsar.store, E = __pulsar.engine;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const peak = () => window.__peak();
  const maxOver = async (ms) => { let m = 0; const t = performance.now(); while (performance.now() - t < ms) { await sleep(20); m = Math.max(m, peak()); } return +m.toFixed(4); };
  const out = {};
  for (const kind of ['synth', 'multi']) {
    const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120;
    d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 64; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d); st.setState({ mode: 'pattern' });
    const id = kind === 'multi' ? __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:string-ensemble' }) : __pulsar.actions.addChannel('synth');
    if (kind === 'synth') st.mutate('s', (q) => { const c = q.channels.find((x) => x.id === id); c.synth.attack = 0.005; c.synth.sustain = 1; c.synth.release = 0.05; });
    await sleep(kind === 'multi' ? 2500 : 300);
    const notes = (fn) => st.mutate('n', (q) => { const pt = q.patterns.find((x) => x.id === q.currentPattern); fn(pt.notes[id] ??= []); });
    const r = {};
    // el release natural del instrumento (string ensemble: 0.8 s, cola hasta 1.28 s) no es una nota colgada
    const tail = kind === 'multi' ? 1400 : 250;
    // A) borrar una nota larga mientras suena
    notes((a) => { a.length = 0; a.push({ id: 'L', key: 60, start: 0, len: 384 * 4 - 1, vel: 0.9 }); });
    E.setPosition(0); E.play(); await sleep(700);
    r.antesDeBorrar = await maxOver(150);
    notes((a) => { a.length = 0; });
    await sleep(tail); r.trasBorrar = await maxOver(400);
    E.stop(); await sleep(300);
    // B) acortar mientras suena
    notes((a) => { a.length = 0; a.push({ id: 'L', key: 60, start: 0, len: 384 * 4 - 1, vel: 0.9 }); });
    E.setPosition(0); E.play(); await sleep(700);
    notes((a) => { a[0].len = 96; }); // ya terminó (la posición es ~1.4 beats)
    await sleep(tail); r.trasAcortar = await maxOver(400);
    E.stop(); await sleep(300);
    // C) mover de tono mientras suena: la nota vieja calla
    notes((a) => { a.length = 0; a.push({ id: 'L', key: 60, start: 0, len: 384 * 4 - 1, vel: 0.9 }); });
    E.setPosition(0); E.play(); await sleep(700);
    notes((a) => { a[0].key = 72; a[0].start = 384 * 3; a[0].len = 96; });
    await sleep(tail); r.trasMover = await maxOver(400);
    E.stop(); await sleep(300);
    // D) muchas ediciones seguidas durante la reproducción, luego borrar todo, luego una nota nueva
    notes((a) => { a.length = 0; });
    E.setPosition(0); E.play();
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 150; i++) {
      notes((a) => {
        const op = rnd();
        if (op < 0.5 || a.length === 0) a.push({ id: 'r' + i, key: 48 + Math.floor(rnd() * 24), start: Math.floor(rnd() * 16) * 24, len: 24 + Math.floor(rnd() * 8) * 48, vel: 0.8 });
        else if (op < 0.8) a.splice(Math.floor(rnd() * a.length), 1);
        else { const n = a[Math.floor(rnd() * a.length)]; n.key += rnd() < 0.5 ? 1 : -1; n.start = Math.floor(rnd() * 16) * 24; n.len = 24 + Math.floor(rnd() * 8) * 48; }
      });
      await sleep(40);
    }
    notes((a) => { a.length = 0; });
    await sleep(tail + 50); r.trasBorrarTodo = await maxOver(800);
    // nota nueva justo delante del cursor (patrón de 64 steps = 4 compases = 1536 ticks a PPQ 96)
    { const pos = E.getPosition() % 1536; const start = (Math.ceil((pos + 60) / 24) * 24) % 1536; notes((a) => { a.push({ id: 'N', key: 64, start, len: 96, vel: 0.9 }); }); }
    await sleep(150); r.notaNuevaSuena = await maxOver(900);
    E.stop(); await sleep(500); r.trasStop = await maxOver(300);
    // E) previsualización rápida (clic en el piano roll / teclas)
    for (let i = 0; i < 60; i++) { const stop = E.previewNote(id, 48 + (i % 24), 0.8); setTimeout(stop, 220); await sleep(15); }
    await sleep(1200); r.trasPrevisualizar = await maxOver(300);
    out[kind] = r;
  }
  return out;
});
console.log(JSON.stringify(res, null, 1));
const bad = [];
for (const [k, r] of Object.entries(res)) {
  if (!(r.antesDeBorrar > 0.02)) bad.push(k + ': no sonaba antes de borrar');
  for (const f of ['trasBorrar', 'trasAcortar', 'trasMover', 'trasBorrarTodo', 'trasStop', 'trasPrevisualizar']) if (r[f] > 0.005) bad.push(`${k}: suena ${f} (${r[f]})`);
  if (!(r.notaNuevaSuena > 0.02)) bad.push(k + ': la nota nueva no suena tras las ediciones');
}
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
console.log('RESULTADO', bad.length ? 'MAL: ' + bad.join('; ') : 'OK');
await close();
process.exit(bad.length ? 1 : 0);
