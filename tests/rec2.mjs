// Grabación de notas (MIDI / teclado) en el Piano Roll:
//  - la posición grabada descuenta la latencia de salida (quien toca sigue lo que oye, no lo que se está calculando)
//  - en modo canción la nota cae en su sitio dentro del patrón aunque el clip no empiece en un múltiplo del patrón
// Web: node tests/rec2.mjs (dist servido en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD node tests/rec2.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const res = await page.evaluate(async () => {
  const st = __pulsar.store, E = __pulsar.engine;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.tempo = []; d.bpm = 120; d.channels = d.channels.slice(0, 1);
  d.patterns = d.patterns.slice(0, 1); d.patterns[0].steps = {}; d.patterns[0].notes = {}; d.patterns[0].length = 16; d.currentPattern = d.patterns[0].id;
  st.replaceProject(d);
  const ch = __pulsar.actions.addChannel('synth');
  st.setState({ pianoChannel: ch, selectedChannel: ch, recording: true });
  const patId = st.getState().project.currentPattern;
  const notes = () => st.getState().project.patterns.find((x) => x.id === patId).notes[ch] ?? [];
  const out = { lat: E.outputLatencySec() };
  // toca una nota cuando el transporte está en `tick` (posición calculada), la mantiene ~0,25 s
  const playAt = async (tick, key) => {
    while (E.getPosition() < tick) await sleep(1);
    const pos = E.getPosition();
    __pulsar.injectMidi([0x90, key, 100]); await sleep(250); __pulsar.injectMidi([0x80, key, 0]);
    return pos;
  };
  // modo patrón
  st.setState({ mode: 'pattern' }); E.stop(); E.setPosition(0); E.play();
  out.patPos = await playAt(96, 60);
  E.stop(); await sleep(300);
  out.patNote = notes().find((n) => n.key === 60);
  // modo canción: clip del patrón desde el tick 576 (compás 2,5); a la posición 576+96 la nota va al beat 2 del patrón
  st.mutate('clip', (q) => { q.clips.push({ id: 'c1', kind: 'pattern', track: 0, start: 576, length: 384, offset: 0, patternId: patId }); });
  st.setState({ mode: 'song' }); E.setPosition(480); E.play();
  out.songPos = await playAt(576 + 96, 64);
  E.stop(); await sleep(300);
  out.songNote = notes().find((n) => n.key === 64);
  st.setState({ recording: false });
  return out;
});
console.log(JSON.stringify(res));
const bad = [];
const bpm = 120, latTicks = (res.lat * bpm * 96) / 60;
const q = 12;
const expect = (pos, offs) => Math.round((pos - offs - latTicks) / q) * q;
if (!res.patNote) bad.push('modo patrón: no se grabó la nota');
else if (Math.abs(res.patNote.start - expect(res.patPos, 0)) > q) bad.push(`modo patrón: nota en ${res.patNote.start}, se esperaba ≈${expect(res.patPos, 0)} (latencia ${latTicks.toFixed(1)} ticks)`);
if (!res.songNote) bad.push('modo canción: no se grabó la nota');
else if (Math.abs(res.songNote.start - expect(res.songPos, 576)) > q) bad.push(`modo canción: nota en ${res.songNote.start}, se esperaba ≈${expect(res.songPos, 576)}`);
if (res.lat <= 0) bad.push('la latencia de salida medida es 0');
if (errs.length) bad.push(...errs);
await close();
console.log(bad.length ? 'FALLOS:\n' + bad.join('\n') : 'OK grabación de notas con latencia y clips desplazados');
process.exit(bad.length ? 1 : 0);
