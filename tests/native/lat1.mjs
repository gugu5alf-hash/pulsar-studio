import { _electron } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const app = await _electron.launch({ executablePath: '/home/user/daw/node_modules/electron/dist/electron', args: ['--no-sandbox', '/home/user/daw'], env: { ...process.env, PULSAR_HOST: '/home/user/daw/native/bin/pulsar-host' } });
const page = await app.firstWindow();
page.on('console', (m) => { if (m.type() === 'error') console.log('ERR', m.text()); });
await page.waitForTimeout(2500);
await page.mouse.click(800, 900);
const out = await page.evaluate(async () => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; }); d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const n = __pulsar.native.useNative.getState();
  const syn = n.list.find((x) => x.name === 'Pulsar Test Synth'), gain = n.list.find((x) => x.name === 'Pulsar Test Gain');
  const id = __pulsar.actions.addNativeInstrument(syn);
  const eng = __pulsar.engine; const ctx = eng.ensure();
  await new Promise((r) => setTimeout(r, 1500));
  const g = eng.graph;
  // grabador con sello de frame en la salida master
  const code = `class Cap extends AudioWorkletProcessor { constructor(){ super(); this.on=false; this.port.onmessage=(e)=>{ this.on=e.data; }; } process(i){ const x=i[0]&&i[0][0]; if(this.on && x){ for(let k=0;k<x.length;k++){ if(Math.abs(x[k])>1e-3){ this.port.postMessage(currentFrame+k); this.on=false; break; } } } return true; } } registerProcessor('cap', Cap);`;
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
  const cap = new AudioWorkletNode(ctx, 'cap'); g.masterOut.connect(cap); const sink = ctx.createGain(); sink.gain.value = 0; cap.connect(sink).connect(ctx.destination);
  const info = g.bridgeInfo(st.getState().project.channels[0].pluginRef);
  const measure = async () => {
    const got = new Promise((r) => { cap.port.onmessage = (e) => r(e.data); });
    cap.port.postMessage(true);
    await new Promise((r) => setTimeout(r, 30));
    const f0 = Math.round(ctx.currentTime * ctx.sampleRate);
    const stop = eng.previewNote(id, 69, 1);
    const f1 = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 2000))]);
    stop?.(); await new Promise((r) => setTimeout(r, 200));
    return f1 == null ? null : f1 - f0;
  };
  const lat = []; for (let i = 0; i < 6; i++) lat.push(await measure());
  // carga en el hilo principal: 10 bloqueos de 150 ms mientras suena una nota
  const stop = eng.previewNote(id, 72, 1);
  const b = g.bridges()[0]; const u0 = await b.stats();
  for (let i = 0; i < 10; i++) { const t = performance.now(); while (performance.now() - t < 150) {} await new Promise((r) => setTimeout(r, 30)); }
  const u1 = await b.stats(); stop?.();
  return { sr: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency, bridge: g.bridgeInfo(st.getState().project.channels[0].pluginRef), infoInicial: info, latenciaNotaMuestras: lat, cortesConHiloBloqueado: u1 - u0 };
});
console.log(JSON.stringify(out));
await app.close();
