// Grabación con el motor nativo (JACK dummy): bucle salida->entrada, alineación de la toma con la nota original, monitorización.
import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import { spawnSync } from 'child_process';
const app = await _electron.launch({
  executablePath: '/home/user/daw/node_modules/electron/dist/electron',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '/home/user/daw'],
  env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' },
});
app.process().stderr.on('data', (d) => { const s = d.toString(); if (/error|pulsar-host/i.test(s)) process.stderr.write('[electron] ' + s); });
const page = await app.firstWindow();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await page.waitForTimeout(3000);
const P = (f, a) => page.evaluate(f, a);
await page.mouse.click(1200, 900);
const dev = await P(async () => { const t = (await __pulsar.nativeEngine.listDevices()).types.find((x) => x.name === 'JACK'); const c = await __pulsar.nativeEngine.openDevice({ type: 'JACK', input: t.inputs[0], sampleRate: 48000, bufferSize: 256 }); __pulsar.engine.setBackend('native'); return { inputs: t.inputs, in: c.input, inCh: c.inputChannels, inLat: c.inputLatency, outLat: c.outputLatency, buf: c.bufferSize }; });
console.log('dispositivo', JSON.stringify(dev));
const lsp = spawnSync('jack_lsp', ['-c']).stdout.toString(); console.log(lsp.split('\n').filter((l) => /Pulsar/.test(l)).join(' | '));
spawnSync('jack_disconnect', ['system:capture_1', 'PulsarStudio:in_1']); spawnSync('jack_disconnect', ['system:capture_2', 'PulsarStudio:in_2']);
console.log('bucle', spawnSync('jack_connect', ['PulsarStudio:out_1', 'PulsarStudio:in_1']).status);
// proyecto: una nota corta de Tri-Synth en el tiempo 2 (tick 192) en la pista 1 de la playlist
await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.bpm = 120; d.tempo = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; });
  d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); }); st.replaceProject(d); st.setState({ mode: 'song' });
  const id = __pulsar.actions.addChannel('synth');
  st.mutate('s', (q) => { const c = q.channels.find((x) => x.id === id); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'sine', level: i === 0 ? 1 : 0, coarse: 0, fine: 0 })); c.synth.attack = 0.001; c.synth.sustain = 1; c.synth.cutoff = 18000; c.synth.filterEnv = 0;
    const pat = q.patterns.find((x) => x.id === q.currentPattern); pat.notes[id] = [{ id: 'n', key: 81, start: 192, len: 24, vel: 1 }];
    q.clips.push({ id: 'cp', kind: 'pattern', track: 0, start: 0, length: 1536, offset: 0, patternId: pat.id }); });
});
const r1 = await P(async () => {
  const { recorder, useRec } = __pulsar.recorder ?? {};
  return { has: !!recorder };
});
console.log('recorder expuesto', JSON.stringify(r1));
await P(() => { globalThis.LAT = 256 / 48; });
const res = await P(async () => {
  const { recorder, useRec } = __pulsar.recorder;
  useRec.setState({ countIn: false, monitor: false, track: 3, channels: 1 }); if (globalThis.LAT !== undefined) __pulsar.store.setState({ prefs: { ...__pulsar.store.getState().prefs, latencyMs: globalThis.LAT } });
  await recorder.open();
  const st0 = useRec.getState().status;
  __pulsar.engine.setPosition(0);
  await recorder.record();
  await new Promise((r) => setTimeout(r, 2600));
  const live = { m: JSON.stringify(__pulsar.nativeEngine.useAudioDevice.getState().meters).slice(0, 300), status: useRec.getState().status, secs: +useRec.getState().takeSeconds.toFixed(2), peaks: recorder.peaks.length, meter: recorder.meter().map((v) => +v.toFixed(3)) };
  await recorder.stop();
  await new Promise((r) => setTimeout(r, 500));
  const p = __pulsar.store.getState().project;
  const clip = p.clips.find((c) => c.recorded);
  if (!clip) return { st0, live, err: 'sin clip' };
  const ref = p.samples.find((s) => s.id === clip.sampleId);
  const buf = __pulsar.getSampleBuffer ? __pulsar.getSampleBuffer(clip.sampleId) : null;
  return { st0, live, clip: { start: clip.start, length: clip.length, track: clip.track }, name: ref?.name, hasBuf: !!buf };
});
console.log('toma', JSON.stringify(res));
// analizar: renderizar solo la pista grabada y la nota original con el motor nativo y comparar onsets
const al = await P(async () => {
  const st = __pulsar.store; const p = JSON.parse(JSON.stringify(st.getState().project));
  const an = (b) => { const x = b.getChannelData(0); let on = -1, pk = 0; for (let i = 0; i < x.length; i++) { pk = Math.max(pk, Math.abs(x[i])); if (on < 0 && Math.abs(x[i]) > 0.02) on = i; } return { on, pk: +pk.toFixed(3) }; };
  const orig = JSON.parse(JSON.stringify(p)); orig.clips = orig.clips.filter((c) => !c.recorded);
  const rec = JSON.parse(JSON.stringify(p)); rec.clips = rec.clips.filter((c) => c.recorded);
  const a = await __pulsar.renderProject(orig, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  const b = await __pulsar.renderProject(rec, { mode: 'song', sampleRate: 48000, tailSec: 0 });
  return { original: an(a), grabada: an(b) };
});
console.log('alineación', JSON.stringify(al));
// monitorización: con monitor activado la entrada suena por el master (bucle: medimos el medidor del master sin reproducir)
console.log(errs.join('\n') || 'sin errores');
await app.process().kill(); process.exit(0);
