import { recorder, useRec } from './audio/recorder';
import * as instLib from './instruments/library';
import { missingInstruments, importSfzFlow, importSf2Flow } from './ui/instrumentsUi';
import * as live from './audio/live';
import { createRoot } from 'react-dom/client';
import App from './App';
import './ui/styles.css';
import { generateBuiltins } from './audio/samples';
import { installKeyboard } from './ui/keys';
import { initMidi, injectMidi, useMidi, enableAllInputs } from './midi/midi';
import { startAutosave, restoreAutosave } from './project/io';
import { engine } from './audio/engine';
import * as store from './state/store';
import * as tempo from './audio/tempo';
import { prepareStretches } from './audio/stretch';
import { initNative, syncLiveInstances, useNative, scanPlugins, captureStates, openEditor, closeEditor } from './native/native';
import * as nativeEngine from './native/engineNative';
import { addNativeInstrument, insertNativeEffect, createAutomation, addChannel, setFxSlot, addPattern } from './state/actions';
import { serialize, deserialize, addUserSampleRaw } from './project/io';
import { encodeWav } from './audio/render';
import { demoProject } from './state/demo';
import { renderMulti, renderProject, peakOf } from './audio/render';

/** Escritorio: el motor nativo abre el dispositivo de audio; si no se puede, se sigue con Web Audio. */
async function startNativeEngine() {
  const pref = store.getState().prefs.audioBackend;
  if (pref === 'web' || !nativeEngine.nativeEngineSupported()) return;
  try {
    await nativeEngine.listDevices();
    await nativeEngine.openStartupDevice();
    engine.setBackend('native');
  } catch (e: any) {
    store.toast(`No se pudo abrir el dispositivo de audio con el motor nativo: ${e?.message ?? e}. Se usa Web Audio.`);
  }
}

async function boot() {
  await generateBuiltins();
  // catálogo de instrumentos multisample; aviso si el proyecto usa instrumentos que faltan en este equipo
  void instLib.loadCatalog().then(() => {
    const warned = new Set<string>();
    const check = () => { const miss = missingInstruments().filter((m) => !warned.has(m)); if (miss.length) { miss.forEach((m) => warned.add(m)); store.toast(`Instrumentos no instalados en este equipo (los canales quedan en silencio, el resto del proyecto se conserva): ${miss.join(', ')}`); } };
    check();
    let last: unknown = null;
    store.useStore.subscribe((st) => { if (st.project.channels !== last) { last = st.project.channels; check(); } });
  });
  // aviso de plugins que no se pueden cargar en este equipo (p. ej. un proyecto hecho en otro sistema operativo)
  {
    const warnedP = new Set<string>();
    useNative.subscribe((s, prev) => {
      if (s.status === prev.status) return;
      const bad: string[] = [];
      for (const [ref, st] of Object.entries(s.status)) {
        if (st !== 'error' || prev.status[ref] === 'error') continue;
        const pi = store.getState().project.plugins.find((x) => x.id === ref);
        const key = pi ? pi.pluginId : ref;
        if (!pi || warnedP.has(key)) continue;
        warnedP.add(key);
        bad.push(`${pi.name} (${pi.format})`);
      }
      if (bad.length) store.toast(`Plugins no disponibles en este equipo (quedan en silencio; sus ajustes se conservan en el proyecto): ${bad.join(', ')}. Los plugins son binarios de cada sistema: instala la versión para ${s.info?.platform ?? 'este sistema'}.`);
    });
  }
  await restoreAutosave().catch(() => false);
  installKeyboard();
  void initMidi();
  startAutosave();
  // el AudioContext se crea con el primer gesto del usuario (requisito de los navegadores)
  const unlock = () => { const c = engine.ensure(); (window as any).__pulsarCtx = c; window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  (window as any).__pulsar = { engine, store, demoProject, renderProject, renderMulti, peakOf, injectMidi, midi: { initMidi, useMidi, enableAllInputs }, tempo, io: { serialize, deserialize, addUserSampleRaw }, encodeWav, native: { useNative, scanPlugins, captureStates, openEditor, closeEditor }, nativeEngine, recorder: { recorder, useRec }, instruments: instLib, instrumentsUi: { importSfzFlow, importSf2Flow }, live, actions: { addNativeInstrument, insertNativeEffect, createAutomation, addChannel, setFxSlot, addPattern } }; // utilidades de depuración / pruebas
  // time-stretch: calcula en segundo plano los buffers de los clips estirados (al abrir o editar)
  let lastClips: unknown = null, lastTempo: unknown = null, lastBpm = 0, stTimer = 0;
  store.useStore.subscribe((s) => {
    const p = s.project;
    if (p.clips === lastClips && p.tempo === lastTempo && p.bpm === lastBpm) return;
    lastClips = p.clips; lastTempo = p.tempo; lastBpm = p.bpm;
    clearTimeout(stTimer); // con retardo: al arrastrar no se procesan los valores intermedios
    stTimer = window.setTimeout(() => void prepareStretches(store.getState().project), 250);
  });
  // plugins nativos (sólo en la app de escritorio con pulsar-host)
  void initNative({
    getProject: () => store.getState().project,
    setPluginState: (id, st) => store.mutateSilent((d) => { const x = d.plugins.find((k) => k.id === id); if (x && x.state !== st) x.state = st; }),
    setPluginValue: (id, idx, v) => store.mutateSilent((d) => { const x = d.plugins.find((k) => k.id === id); if (x) { x.values ??= {}; x.values[idx] = v; } }),
    onChange: () => {},
  }).then(() => startNativeEngine());
  let lastPlugins: unknown = null;
  store.useStore.subscribe((s) => { if (s.project.plugins !== lastPlugins) { lastPlugins = s.project.plugins; syncLiveInstances(s.project); } });
  createRoot(document.getElementById('root')!).render(<App />);
}
boot();
