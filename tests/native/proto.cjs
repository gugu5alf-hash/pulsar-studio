// Prueba del host nativo sin Electron: escaneo, carga, audio, parámetros, estado y editor.
const path = require('path');
const DAW = process.env.DAW_DIR || '/home/user/daw';
const { NativeHost } = require(path.join(DAW, 'electron', 'native-host.cjs'));
const BIN = process.env.PULSAR_HOST || '/home/user/native-build/pulsar-host/PulsarHost_artefacts/Release/pulsar-host';
const VST = process.env.PULSAR_TEST_VST || '/home/user/native-build/test-plugins';
const h = new NativeHost(BIN);
h.on('log', (l) => process.stderr.write('[host] ' + l));
const events = [];
h.on('event', (e) => { if (e.event !== 'scanProgress') events.push(e); });
const audioWait = new Map();
h.on('audio', (ab) => { const dv = new DataView(ab); const seq = dv.getUint32(4, true); const r = audioWait.get(seq); if (r) { audioWait.delete(seq); r(ab); } });
let seq = 0;
function block(inst, frames, inputs, evs = []) {
  const s = ++seq;
  const inCh = inputs.length;
  const ab = new ArrayBuffer(24 + evs.length * 8 + inCh * frames * 4);
  const dv = new DataView(ab);
  [inst, s, frames, inCh, evs.length].forEach((v, i) => dv.setUint32(i * 4, v, true));
  evs.forEach((e, i) => { dv.setUint32(20 + i * 8, e[0], true); dv.setUint8(24 + i * 8, e[1]); dv.setUint8(25 + i * 8, e[2]); dv.setUint8(26 + i * 8, e[3]); });
  const f = new Float32Array(ab, 24 + evs.length * 8);
  inputs.forEach((ch, c) => f.set(ch, c * frames));
  return new Promise((res) => { audioWait.set(s, (out) => { const d = new DataView(out); const fr = d.getUint32(8, true), oc = d.getUint32(12, true); const o = new Float32Array(out.slice(16)); res(Array.from({ length: oc }, (_, c) => o.subarray(c * fr, (c + 1) * fr))); }); h.audio(ab); });
}
const peak = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
(async () => {
  await h.start();
  console.log('hello', JSON.stringify(await h.request('hello')));
  try { const dv = await h.request('engine.devices'); console.log('tipos de dispositivo', JSON.stringify((dv.types || dv).map ? (dv.types || dv).map((t) => [t.name, (t.outputs || []).length]) : dv)); } catch (e) { console.log('engine.devices', String(e)); }
  const t0 = Date.now();
  const sc = await h.request('scan', { paths: [VST] }, 120000);
  console.log('scan', (Date.now() - t0) + 'ms', sc.plugins.map((p) => `${p.name} [${p.format}${p.isInstrument ? ', instrumento' : ''}] ${p.category}`), 'fallidos', sc.failed.length);
  const gainD = sc.plugins.find((p) => p.name === 'Pulsar Test Gain'), synD = sc.plugins.find((p) => p.name === 'Pulsar Test Synth');
  const g = await h.request('create', { inst: 1, desc: gainD, sampleRate: 48000, blockSize: 128 });
  console.log('create gain', g.name, 'in', g.inputs, 'out', g.outputs, 'lat', g.latency, 'params', g.params.map((p) => `${p.index}:${p.name}=${p.text}`).join(', '));
  const sine = new Float32Array(128).map((_, i) => 0.5 * Math.sin(2 * Math.PI * 1000 * i / 48000));
  let out = await block(1, 128, [sine, sine]);
  console.log('gain 0 dB peak', peak(out[0]).toFixed(4), '(entrada', peak(sine).toFixed(4) + ')');
  // +6 dB: valor normalizado (6+24)/48
  console.log('setParam', await h.request('setParam', { inst: 1, index: 0, value: 30 / 48 }));
  out = await block(1, 128, [sine, sine]);
  console.log('gain +6 dB peak', peak(out[0]).toFixed(4));
  const st = await h.request('getState', { inst: 1 });
  await h.request('setParam', { inst: 1, index: 0, value: 0.5 });
  await h.request('setParam', { inst: 1, index: 1, value: 1 });
  out = await block(1, 128, [sine, sine]);
  console.log('0 dB + invert: muestra 10', sine[10].toFixed(4), '->', out[0][10].toFixed(4));
  const after = await h.request('setState', { inst: 1, data: st });
  console.log('setState ->', after.map((p) => `${p.name}=${p.text}`).join(', '));
  out = await block(1, 128, [sine, sine]);
  console.log('tras restaurar estado peak', peak(out[0]).toFixed(4));
  // sinte: nota 69 (A4) en el offset 32
  const s = await h.request('create', { inst: 2, desc: synD, sampleRate: 48000, blockSize: 256 });
  console.log('create synth', s.name, 'instrumento', s.isInstrument, 'params', s.params.length);
  out = await block(2, 256, [], [[32, 0x90, 69, 127]]);
  const firstNZ = out[0].findIndex((v) => Math.abs(v) > 1e-6);
  let n = 4800, buf = [];
  for (let k = 0; k < n / 256; k++) { const o = await block(2, 256, []); buf.push(...o[0]); }
  let zc = 0; for (let i = 1; i < buf.length; i++) if ((buf[i - 1] < 0) !== (buf[i] < 0)) zc++;
  console.log('synth: primera muestra', firstNZ, 'frecuencia ≈', (zc / 2 / (buf.length / 48000)).toFixed(1), 'Hz, pico', peak(buf).toFixed(3));
  out = await block(2, 256, [], [[0, 0x80, 69, 0]]);
  console.log('note off peak', peak(out[0]));
  // rendimiento: 2000 bloques de 128 por el protocolo
  const t1 = Date.now();
  for (let k = 0; k < 2000; k++) await block(1, 128, [sine, sine]);
  const ms = Date.now() - t1;
  console.log('ida y vuelta por bloque', (ms / 2000).toFixed(3), 'ms (un bloque de 128 a 48 kHz dura 2.667 ms)');
  // editor (necesita pantalla)
  try { console.log('openEditor', JSON.stringify(await h.request('openEditor', { inst: 1 }))); await new Promise((r) => setTimeout(r, 1500)); } catch (e) { console.log('openEditor error:', e.message); }
  console.log('destroy', await h.request('destroy', { inst: 2 }));
  console.log('eventos', events.map((e) => e.event).join(','));
  h.stop();
  setTimeout(() => process.exit(0), 2000);
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
