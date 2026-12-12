// Prueba por plataforma (Windows, macOS, Linux) de la app de escritorio, en desarrollo o ya instalada.
//   node tests/native/plat.mjs                 → app de la carpeta de desarrollo (DAW_DIR) con el motor de native/bin
//   node tests/native/plat.mjs <ejecutable>    → app instalada (motor y biblioteca desde sus resources)
// Comprueba, y anota en un informe JSON (PLAT_REPORT), qué funcionó de verdad en esta máquina:
//   1. motor nativo: arranca, versión, formatos de plugin;
//   2. cada tipo de dispositivo de audio que tenga salidas (WASAPI, DirectSound, ASIO, CoreAudio, ALSA, JACK…):
//      se abre, el motor corre (avanza el reloj del dispositivo) y una nota en vivo llega al master;
//   3. grabación: si hay un dispositivo de bucle (VB-CABLE, Background Music, JACK) se graba la propia salida;
//   4. MIDI: entradas visibles; si existe la entrada PLAT_MIDI_IN (puerto virtual de la CI) sus notas tocan el canal;
//   5. plugins de prueba (PULSAR_TEST_VST; VST3, y AudioUnit en macOS): escaneo, instrumento y efecto, tono correcto,
//      automatización de un parámetro, guardar y reabrir el proyecto (estado incluido), export, editor gráfico;
//   6. instrumento multisample de la biblioteca: export nativo = web.
// Sin dispositivo de audio (máquina sin tarjeta) los puntos 2–4 quedan como "sin dispositivo", no como fallo.
import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawnSync } from 'child_process';
import { _electron, DAW, ELECTRON, HOST, TMP, launchArgs } from './env.mjs';

const PACKAGED = process.argv[2];
const VST = process.env.PULSAR_TEST_VST || '';
const REPORT = process.env.PLAT_REPORT || path.join(TMP, 'plat.json');
const MIDI_IN = process.env.PLAT_MIDI_IN || '';
const REQUIRE_AUDIO = !!process.env.PLAT_REQUIRE_AUDIO;
const rep = { platform: process.platform, arch: process.arch, os: os.release(), packaged: !!PACKAGED, steps: {} };
const step = (k, v) => { rep.steps[k] = v; console.log(k, JSON.stringify(v)); };

const env = { ...process.env };
let launch;
if (PACKAGED) { delete env.PULSAR_HOST; delete env.PULSAR_LIB; launch = { executablePath: PACKAGED, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], env, cwd: TMP }; }
else { env.PULSAR_HOST = HOST; launch = { executablePath: ELECTRON, args: launchArgs(), env }; }
const app = await _electron.launch({ ...launch, timeout: 90000 });
app.process().stderr?.on('data', (d) => { const s = d.toString(); if (/error|pulsar-host/i.test(s)) process.stderr.write('[app] ' + s); });
const page = await app.firstWindow();
const errs = [];
page.on('dialog', (d) => d.dismiss().catch(() => {}));
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errs.push(m.text()); });
await page.waitForFunction(() => window.__pulsar, null, { timeout: 60000 });
await page.waitForTimeout(2500);
await page.mouse.click(600, 400);
const P = (f, a) => page.evaluate(f, a);
const finish = async (code) => {
  rep.errors = errs.slice(0, 20);
  fs.writeFileSync(REPORT, JSON.stringify(rep, null, 2));
  console.log('informe', REPORT);
  try { app.process().kill(); } catch { /* */ }
  process.exit(code);
};

// 1) motor nativo
const info = await P(async () => {
  const n = __pulsar.native.useNative.getState();
  return { available: !!n.available, info: n.info, error: n.error ?? null, dirs: window.pulsarLib ? await window.pulsarLib.dirs() : null, title: document.title };
});
step('motor', info);
if (!info.available) { console.log('RESULTADO MAL (motor nativo no disponible)'); await finish(1); }

// 2) dispositivos de audio
const devs = await P(async () => (await __pulsar.nativeEngine.listDevices()).types.map((t) => ({ name: t.name, outputs: t.outputs, inputs: t.inputs })));
step('tiposDeDispositivo', devs);
// canal de prueba: Tri-Synth con seno simple para medir en vivo
await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120;
  d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const id = __pulsar.actions.addChannel('synth');
  st.mutate('s', (q) => { const c = q.channels.find((x) => x.id === id); c.synth.osc = c.synth.osc.map((o, i) => ({ ...o, wave: 'sine', level: i === 0 ? 1 : 0, coarse: 0, fine: 0 })); c.synth.attack = 0.001; c.synth.sustain = 1; c.synth.cutoff = 18000; c.synth.filterEnv = 0; });
  st.setState({ selectedChannel: id, pianoChannel: id });
});
const audio = [];
for (const t of devs.filter((x) => x.outputs.length)) {
  const r = await P(async (type) => {
    const ne = __pulsar.nativeEngine; const out = {};
    try {
      // algunos modos (p. ej. WASAPI exclusivo) solo aceptan el formato nativo del dispositivo: se prueban varios
      let c = null; const tries = [];
      for (const cfg of [{ sampleRate: 48000, bufferSize: 256 }, { sampleRate: 44100, bufferSize: 512 }, { sampleRate: 48000, bufferSize: 480 }, {}]) {
        try { c = await Promise.race([ne.openDevice({ type, output: undefined, input: undefined, sampleRate: cfg.sampleRate ?? 0, bufferSize: cfg.bufferSize ?? 0 }), new Promise((_, rej) => setTimeout(() => rej(new Error('tiempo agotado al abrir')), 15000))]); break; }
        catch (e) { tries.push(`${cfg.sampleRate ?? 'auto'}/${cfg.bufferSize ?? 'auto'}: ${String(e?.message ?? e).replace(/^.*Error: /, '')}`); }
      }
      if (tries.length) out.intentosFallidos = tries;
      if (!c) throw new Error('no se pudo abrir con ningún formato');
      __pulsar.engine.setBackend('native');
      Object.assign(out, { output: c.output, sampleRate: c.sampleRate, buffer: c.bufferSize, outLatency: c.outputLatency, sizes: c.sizes });
      await new Promise((r) => setTimeout(r, 600));
      const m0 = ne.useAudioDevice.getState().meters; const tA = performance.now();
      __pulsar.live.liveNoteOn('mouse', 69, 0.9);
      let mx = 0; const t0 = performance.now();
      while (performance.now() - t0 < 1500) { await new Promise((r) => setTimeout(r, 30)); const m = ne.useAudioDevice.getState().meters; if (m?.master) mx = Math.max(mx, ...m.master); }
      __pulsar.live.liveNoteOff('mouse', 69);
      const m1 = ne.useAudioDevice.getState().meters; const secs = (performance.now() - tA) / 1000;
      out.framesAdvanced = (m1?.frame ?? 0) - (m0?.frame ?? 0);
      // ritmo del reloj del dispositivo respecto al tiempo real (1 = correcto; los medidores llegan cada ~33 ms)
      out.clockRatio = +(out.framesAdvanced / (secs * (c.sampleRate || 48000))).toFixed(2);
      out.peak = +mx.toFixed(3); out.xruns = m1?.xruns ?? null; out.noteLatMs = m1?.noteLat != null ? +m1.noteLat.toFixed(1) : null;
      out.ok = out.framesAdvanced > 0 && mx > 0.01 && out.clockRatio > 0.85 && out.clockRatio < 1.15;
      await ne.closeDevice(); await new Promise((r) => setTimeout(r, 1000));
    } catch (e) { out.error = String(e?.message ?? e); out.ok = false; }
    return out;
  }, t.name);
  audio.push({ type: t.name, ...r });
}
// segundo intento de los tipos que fallaron, para distinguir un fallo fijo de uno intermitente
for (const a of audio.filter((x) => !x.ok)) {
  const again = await P(async (type) => {
    const ne = __pulsar.nativeEngine;
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const c = await ne.openDevice({ type, sampleRate: 48000, bufferSize: 256 });
      await new Promise((r) => setTimeout(r, 600));
      const m0 = ne.useAudioDevice.getState().meters; const tA = performance.now();
      __pulsar.live.liveNoteOn('mouse', 69, 0.9); let mx = 0;
      while (performance.now() - tA < 1500) { await new Promise((r) => setTimeout(r, 30)); const m = ne.useAudioDevice.getState().meters; if (m?.master) mx = Math.max(mx, ...m.master); }
      __pulsar.live.liveNoteOff('mouse', 69);
      const m1 = ne.useAudioDevice.getState().meters; const fr = (m1?.frame ?? 0) - (m0?.frame ?? 0);
      const ratio = +(fr / (((performance.now() - tA) / 1000) * (c.sampleRate || 48000))).toFixed(2);
      await ne.closeDevice();
      return { framesAdvanced: fr, clockRatio: ratio, peak: +mx.toFixed(3), ok: fr > 0 && mx > 0.01 && ratio > 0.85 && ratio < 1.15 };
    } catch (e) { return { error: String(e?.message ?? e), ok: false }; }
  }, a.type);
  a.segundoIntento = again;
}
step('audioEnVivo', audio.length ? audio : 'sin dispositivo de salida');

// 3) grabación con bucle salida → entrada
const loopIn = /CABLE Output|Background Music|BlackHole|Loopback|Monitor of|PulsarStudio/i;
let recording = 'sin dispositivo de bucle'; const recAttempts = [];
for (const t of devs) {
  const inp = t.inputs.find((n) => loopIn.test(n)) ?? (t.name === 'JACK' ? t.inputs[0] : undefined);
  if (!inp) continue;
  const outp = t.outputs.find((n) => /CABLE Input|Speakers \(VB-Audio|Background Music|BlackHole|Loopback/i.test(n)) ?? t.outputs[0];
  if (!outp) continue;
  recording = await P(async ({ type, inp, outp }) => {
    const ne = __pulsar.nativeEngine; const out = { type, input: inp, output: outp };
    try {
      const c = await ne.openDevice({ type, input: inp, output: outp, sampleRate: 48000, bufferSize: 256 });
      __pulsar.engine.setBackend('native');
      out.inputChannels = c.inputChannels; out.inLatency = c.inputLatency;
      return out;
    } catch (e) { out.error = String(e?.message ?? e); return out; }
  }, { type: t.name, inp, outp });
  if (recording.error) { recAttempts.push(recording); continue; }
  if (t.name === 'JACK') { spawnSync('jack_connect', ['PulsarStudio:out_1', 'PulsarStudio:in_1']); spawnSync('jack_connect', ['PulsarStudio:out_2', 'PulsarStudio:in_2']); }
  const rec = await P(async () => {
    const ne = __pulsar.nativeEngine;
    await ne.recordStart();
    await new Promise((r) => setTimeout(r, 300));
    __pulsar.live.liveNoteOn('mouse', 69, 0.9); await new Promise((r) => setTimeout(r, 800)); __pulsar.live.liveNoteOff('mouse', 69);
    await new Promise((r) => setTimeout(r, 400));
    const take = await ne.recordStop(2);
    let pk = 0; for (const ch of take.data) for (const v of ch) pk = Math.max(pk, Math.abs(v));
    return { frames: take.frames, sampleRate: take.sampleRate, overflow: take.overflow, peak: +pk.toFixed(3) };
  });
  recording = { ...recording, ...rec, ok: rec.frames > 0 && rec.peak > 0.01 };
  if (recording.ok) break;
  recAttempts.push(recording);
}
if (recAttempts.length && !recording.ok) recording = { ok: false, intentos: recAttempts };
else if (recAttempts.length) recording.intentosFallidos = recAttempts;
step('grabacion', recording);
await P(async () => { try { await __pulsar.nativeEngine.closeDevice(); } catch { /* */ } __pulsar.nativeEngine.setEngineMode(true); });

// 4) MIDI
const midi = await P(async (want) => {
  const M = __pulsar.midi; await M.initMidi();
  const s = M.useMidi.getState(); const out = { status: s.status, inputs: s.inputs.map((i) => i.name) };
  if (!want) return out;
  let t0 = performance.now(); while (performance.now() - t0 < 8000 && !M.useMidi.getState().inputs.some((i) => i.name.includes(want))) await new Promise((r) => setTimeout(r, 200));
  out.inputs = M.useMidi.getState().inputs.map((i) => i.name);
  if (!out.inputs.some((n) => n.includes(want))) { out.virtual = 'no apareció ' + want; out.ok = false; return out; }
  M.enableAllInputs();
  const a0 = M.useMidi.getState().activity; let notes = 0;
  const unsub = __pulsar.live.useLive.subscribe((st, prev) => { if (Object.keys(st.active).length > Object.keys(prev.active).length) notes++; });
  t0 = performance.now(); while (performance.now() - t0 < 6000 && notes === 0) await new Promise((r) => setTimeout(r, 100));
  unsub();
  out.activity = M.useMidi.getState().activity - a0; out.notesPlayed = notes; out.last = M.useMidi.getState().last; out.ok = notes > 0;
  return out;
}, MIDI_IN);
step('midi', midi);

// 5) plugins de prueba
const plugins = [];
if (VST) {
  const scan = await P(async (dir) => {
    const n = __pulsar.native; n.useNative.setState({ extraPaths: [dir] });
    await n.scanPlugins();
    const s = n.useNative.getState();
    return s.list.filter((d) => /Pulsar Test/.test(d.name)).map((d) => ({ name: d.name, format: d.format, id: d.id, isInstrument: d.isInstrument }));
  }, VST);
  step('escaneo', scan);
  for (const fmt of [...new Set(scan.map((d) => d.format))]) {
    const r = await P(async (fmt) => {
      const n = __pulsar.native; const st = __pulsar.store; const out = { format: fmt };
      const list = n.useNative.getState().list.filter((d) => d.format === fmt);
      const syn = list.find((d) => d.name === 'Pulsar Test Synth'), gain = list.find((d) => d.name === 'Pulsar Test Gain');
      if (!syn || !gain) { out.error = 'faltan plugins de prueba en ' + fmt; return out; }
      const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.tempo = []; d.bpm = 120; d.plugins = [];
      d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 32; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
      st.replaceProject(d); st.setState({ mode: 'song' });
      const chId = __pulsar.actions.addNativeInstrument(syn);
      const track = st.getState().project.channels.find((c) => c.id === chId).mixerTrack;
      const gref = __pulsar.actions.insertNativeEffect(track, gain);
      await new Promise((r) => setTimeout(r, 1500));
      // nota La4 durante 2 compases; automatización de la ganancia: 0 dB el primer compás, +6 dB el segundo
      st.mutate('prueba', (q) => {
        const pat = q.patterns.find((x) => x.id === q.currentPattern); pat.notes[chId] = [{ id: 'n', key: 69, start: 0, len: 768, vel: 1 }];
        q.clips.push({ id: 'cp', kind: 'pattern', track: 0, start: 0, length: 768, offset: 0, patternId: pat.id });
        q.automations.push({ id: 'au', name: 'Gain', target: `pl:${gref}:0`, color: '#c9a15b', points: [{ t: 0, v: 0.5 }, { t: 383, v: 0.5 }, { t: 384, v: 30 / 48 }, { t: 768, v: 30 / 48 }] });
        q.clips.push({ id: 'ca', kind: 'automation', track: 1, start: 0, length: 768, offset: 0, autoId: 'au' });
      });
      const an = (b) => {
        const x = b.getChannelData(0), sr = b.sampleRate, h = Math.round(sr * 2); // un compás a 120 = 2 s
        const rms = (a, z) => { let s = 0; for (let i = a; i < z; i++) s += x[i] * x[i]; return Math.sqrt(s / (z - a)); };
        let zc = 0; const a0 = Math.round(sr * 0.5), a1 = Math.round(sr * 1.5); for (let i = a0 + 1; i < a1; i++) if ((x[i - 1] < 0) !== (x[i] < 0)) zc++;
        return { hz: +(zc / 2 / ((a1 - a0) / sr)).toFixed(1), rms1: +rms(Math.round(sr * 0.3), h - 4800).toFixed(4), rms2: +rms(h + 4800, 2 * h - 4800).toFixed(4) };
      };
      const p1 = st.getState().project;
      const b1 = await __pulsar.renderProject(p1, { mode: 'song', sampleRate: 48000, tailSec: 0.2 });
      const a1 = an(b1); out.export = { ...a1, automationDb: +(20 * Math.log10(a1.rms2 / a1.rms1)).toFixed(2) };
      // guardar (con el estado de los plugins) y reabrir
      await n.captureStates();
      const json = __pulsar.io.serialize(st.getState().project);
      st.replaceProject(__pulsar.demoProject()); await new Promise((r) => setTimeout(r, 500));
      st.replaceProject(await __pulsar.io.deserialize(json)); await new Promise((r) => setTimeout(r, 1500));
      const p2 = st.getState().project;
      const b2 = await __pulsar.renderProject(p2, { mode: 'song', sampleRate: 48000, tailSec: 0.2 });
      const x = b1.getChannelData(0), y = b2.getChannelData(0); let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < Math.min(x.length, y.length); i++) { sxy += x[i] * y[i]; sxx += x[i] * x[i]; syy += y[i] * y[i]; }
      out.reopen = { plugins: p2.plugins.map((q) => q.name), corr: +(sxy / Math.sqrt(sxx * syy)).toFixed(5) };
      out.wavBytes = __pulsar.encodeWav(b2, 24).size;
      // editor gráfico
      try { await n.openEditor(gref); await new Promise((r) => setTimeout(r, 1200)); await n.closeEditor(gref); out.editor = 'abierto y cerrado'; } catch (e) { out.editor = 'error: ' + (e?.message ?? e); }
      out.ok = Math.abs(a1.hz - 440) < 3 && Math.abs(out.export.automationDb - 6) < 1 && out.reopen.corr > 0.999 && out.wavBytes > 1000 && !/error/.test(out.editor);
      return out;
    }, fmt);
    plugins.push(r);
  }
}
step('plugins', plugins.length ? plugins : 'sin plugins de prueba (PULSAR_TEST_VST)');

// 6) instrumento multisample: export nativo = web
const inst = await P(async () => {
  const st = __pulsar.store; const out = {};
  try {
    const t0 = performance.now(); while (!__pulsar.instruments.useInstruments.getState().ready && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 200));
    const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.plugins = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
    st.replaceProject(d); st.setState({ mode: 'pattern' });
    const id = __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:grand-piano' });
    st.mutate('n', (q) => { q.patterns.find((x) => x.id === q.currentPattern).notes[id] = [{ id: 'a', key: 60, start: 0, len: 192, vel: 0.8 }, { id: 'b', key: 64, start: 0, len: 192, vel: 0.8 }]; });
    const p = st.getState().project;
    __pulsar.nativeEngine.setEngineMode(true); const a = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
    __pulsar.nativeEngine.setEngineMode(false); const b = await __pulsar.renderProject(p, { mode: 'pattern', sampleRate: 48000, tailSec: 0.5 });
    __pulsar.nativeEngine.setEngineMode(true);
    const x = a.getChannelData(0), y = b.getChannelData(0); let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < Math.min(x.length, y.length); i++) { sxy += x[i] * y[i]; sxx += x[i] * x[i]; syy += y[i] * y[i]; }
    out.corr = +(sxy / Math.sqrt(sxx * syy)).toFixed(5); out.rms = +Math.sqrt(sxx / x.length).toFixed(4); out.ok = out.corr > 0.999 && out.rms > 0.001;
  } catch (e) { out.error = String(e?.message ?? e); out.ok = false; }
  return out;
});
step('instrumentoBiblioteca', inst);

// resultado
const audioOk = audio.some((a) => a.ok);
const fails = [];
if (VST && !(plugins.length && plugins.every((p) => p.ok))) fails.push('plugins');
if (!inst.ok) fails.push('instrumento');
if (REQUIRE_AUDIO && !audioOk) fails.push('audio en vivo');
if (MIDI_IN && !midi.ok) fails.push('midi');
rep.result = { audioOk, typesOk: audio.filter((a) => a.ok).map((a) => a.type), recordingOk: !!recording.ok, midiOk: midi.ok ?? null, pluginsOk: plugins.map((p) => [p.format, !!p.ok]), instrumentOk: !!inst.ok, fails };
console.log(errs.length ? 'errores: ' + errs.slice(0, 5).join(' | ') : 'sin errores');
console.log('RESULTADO', fails.length ? 'MAL (' + fails.join(', ') + ')' : 'OK');
await finish(fails.length ? 1 : 0);
