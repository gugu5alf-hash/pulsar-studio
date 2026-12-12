// Instrumentos que "suenan como otros": se toca un instrumento con el teclado, se cambia de canal y se toca otro.
// Al soltar las teclas el primero calla del todo (no quedan notas colgadas que se mezclen con el segundo), y cada
// canal suena solo por su propia pista del mixer. Se espera a que el reloj del motor pase de 30 s (las
// previsualizaciones del motor nativo dejaban de poder soltarse a partir de ahí).
// Web: node tests/inst2.mjs (dist en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD node tests/inst2.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const res = await page.evaluate(async () => {
  const st = __pulsar.store, E = __pulsar.engine, L = __pulsar.live;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pk = (id) => { const s = E.graph?.strip(id); return s ? Math.max(...s.readMeter()) : 0; };
  const over = async (ms, ids) => { const m = {}; ids.forEach((i) => (m[i] = 0)); const t = performance.now(); while (performance.now() - t < ms) { await sleep(20); for (const i of ids) m[i] = Math.max(m[i], pk(i)); } for (const i of ids) m[i] = +m[i].toFixed(4); return m; };
  const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120;
  d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const a = __pulsar.actions.addChannel('multi', { name: 'Cuerdas', instrumentId: 'lib:string-ensemble' });
  const b = __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:electric-grand' });
  st.mutate('m', (q) => { q.channels.find((c) => c.id === a).mixerTrack = 1; q.channels.find((c) => c.id === b).mixerTrack = 2; });
  await sleep(4000);
  while (E.now() < 32) await sleep(500);
  const r = { reloj: +E.now().toFixed(1) };
  // tocar cuerdas: acordes rápidos y notas sueltas, como con el teclado del PC
  st.setState({ pianoChannel: a, selectedChannel: a });
  const m1 = over(2100, [1, 2]); // se mide mientras se toca
  for (let i = 0; i < 40; i++) { const k = 48 + ((i * 7) % 24); L.liveNoteOn('qwerty', k, 0.8); await sleep(30); L.liveNoteOff('qwerty', k); await sleep(20); }
  r.cuerdasSonando = await m1;
  // cambiar al piano y tocar: las cuerdas deben callar tras su release (0.8 s)
  st.setState({ pianoChannel: b, selectedChannel: b });
  await sleep(1500);
  const m2 = over(900, [1, 2]);
  for (let i = 0; i < 6; i++) { L.liveNoteOn('qwerty', 60 + i, 0.8); await sleep(150); L.liveNoteOff('qwerty', 60 + i); }
  r.pianoSonando = await m2;
  // previsualizar en el Piano Roll del piano y soltar
  for (let i = 0; i < 20; i++) { const stop = E.previewNote(b, 50 + i, 0.8); await sleep(40); stop(); }
  await sleep(2500);
  r.alFinal = await over(400, [1, 2]);
  return r;
});
console.log(JSON.stringify(res));
const bad = [];
if (!(res.cuerdasSonando[1] > 0.01)) bad.push('las cuerdas no suenan');
if (res.cuerdasSonando[2] > 0.001) bad.push('las cuerdas suenan por la pista del piano');
if (!(res.pianoSonando[2] > 0.01)) bad.push('el piano no suena');
if (res.pianoSonando[1] > 0.003) bad.push(`siguen sonando las cuerdas al tocar el piano (${res.pianoSonando[1]})`);
if (res.alFinal[1] > 0.003 || res.alFinal[2] > 0.003) bad.push('quedan notas colgadas al final');
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
console.log('RESULTADO', bad.length ? 'MAL: ' + bad.join('; ') : 'OK');
await close();
process.exit(bad.length ? 1 : 0);
