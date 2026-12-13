import { useState, useEffect } from 'react';
import { useStore, getState, setState, jumpHistory, prunePast, toast, DEFAULT_PREFS, hint } from '../../state/store';
import { engine } from '../../audio/engine';
import * as nativeEngine from '../../native/engineNative';
import { useNative } from '../../native/native';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { renderProject, renderRange, renderMulti, normalizeBuffer, peakOf, type RenderOpts } from '../../audio/render';
import { encodeAudio, extOf, oggKbps, MP3_BITRATES, type EncodeOpts, type ExportFormat } from '../../audio/encode';
import { makeZip } from '../../util/zip';
import { timeline } from '../../audio/tempo';
import { download, safeFileName } from '../../project/io';
import { songLength } from '../../audio/sequence';
import { PPQ } from '../../state/types';
import { gainToDb } from '../../util/misc';

export function ExportWindow() {
  const loopOn = useStore((s) => s.project.loop.enabled);
  const p = useStore((s) => s.project);
  const [mode, setMode] = useState<'song' | 'pattern' | 'loop' | 'section'>('song');
  const [markerId, setMarkerId] = useState('');
  const [sr, setSr] = useState(44100);
  const [fmt, setFmt] = useState<ExportFormat>('wav');
  const [bits, setBits] = useState<16 | 24 | 32>(24);
  const [mp3Mode, setMp3Mode] = useState<'cbr' | 'vbr'>('cbr');
  const [mp3Bitrate, setMp3Bitrate] = useState<(typeof MP3_BITRATES)[number]>(320);
  const [mp3Vbr, setMp3Vbr] = useState(0);
  const [oggQ, setOggQ] = useState(6);
  const [tail, setTail] = useState(2);
  const [norm, setNorm] = useState(false);
  const [stems, setStems] = useState(false);
  const [stemSel, setStemSel] = useState<number[] | null>(null);
  const [stemMaster, setStemMaster] = useState(true);
  const [zip, setZip] = useState(true);
  const [prog, setProg] = useState<number | null>(null);
  const [result, setResult] = useState('');

  const markers = [...p.markers].sort((x, y) => x.tick - y.tick);
  const mk = markers.find((m) => m.id === markerId) ?? markers[0];
  const sectionRange = mk ? { start: mk.tick, end: markers.find((m) => m.tick > mk.tick)?.tick ?? songLength(p) } : undefined;
  const ropts = (): RenderOpts => ({ mode: mode === 'pattern' ? 'pattern' : 'song', loopRange: mode === 'loop', range: mode === 'section' ? sectionRange : undefined, sampleRate: sr, tailSec: tail });
  const rr = renderRange(p, ropts());
  const tlx = timeline(p, rr.mode);
  const seconds = tlx.sec(rr.end) - tlx.sec(rr.start);

  // pistas del mixer que reciben algo (canales, pistas de audio del playlist o envíos de otras pistas)
  const used = new Set<number>();
  p.channels.forEach((c) => used.add(c.mixerTrack));
  p.clips.forEach((c) => { if (c.kind === 'audio') used.add(p.tracks[c.track]?.mixer ?? 0); });
  p.mixer.forEach((m) => m.routes.forEach((r) => { if (used.has(m.id)) used.add(r); }));
  const inserts = p.mixer.filter((m) => m.id !== 0);
  const sel = stemSel ?? inserts.filter((m) => used.has(m.id)).map((m) => m.id);
  const enc: EncodeOpts = { format: fmt, wavBits: bits, mp3Mode, mp3Bitrate, mp3Vbr, oggQuality: oggQ };
  const safe = (x: string) => x.replace(/[\\/:*?"<>|]/g, '_').trim() || 'export';
  const base = safe(p.name || 'export') + (mode === 'section' && mk ? ` - ${safe(mk.name)}` : mode === 'pattern' ? ' - patron' : mode === 'loop' ? ' - bucle' : '');
  const ext = extOf(fmt);

  const go = async () => {
    setProg(0); setResult('');
    try {
      const t0 = performance.now();
      const proj = getState().project;
      if (!stems) {
        const buf = await renderProject(proj, { ...ropts(), onProgress: (f) => setProg(f * 0.85) });
        const pk = peakOf(buf);
        if (norm) normalizeBuffer(buf, 0.98);
        const blob = await encodeAudio(buf, enc, (f) => setProg(0.85 + f * 0.15));
        const name = safeFileName(`${base}.${ext}`);
        download(blob, name);
        setResult(`✓ ${name} · ${buf.duration.toFixed(1)} s · ${(blob.size / 1048576).toFixed(2)} MB · pico ${gainToDb(pk).toFixed(1)} dBFS${pk > 1 && !norm ? ' (¡clipping! activa normalizar o baja el master)' : ''} · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        toast(`Exportación ${ext.toUpperCase()} completada`);
      } else {
        const ids = [...sel, ...(stemMaster ? [-1] : [])];
        if (!ids.length) { setResult('Error: elige al menos una pista para los stems'); setProg(null); return; }
        const r = await renderMulti(proj, { ...ropts(), onProgress: (f) => setProg(f * 0.7) }, ids);
        const bufs = ids.map((id) => r.stems.get(id)!);
        const pk = Math.max(...bufs.map(peakOf));
        // normalizar con una ganancia común: los stems siguen sumando la mezcla
        if (norm && pk > 0) for (const b of bufs) normalizeBuffer(b, (0.98 * peakOf(b)) / pk);
        const files: { name: string; blob: Blob }[] = [];
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          const m = proj.mixer.find((x) => x.id === id);
          const nm = id === -1 ? 'Master' : `${String(id).padStart(2, '0')} ${safe(m?.name ?? 'Insert ' + id)}`;
          files.push({ name: `${base} - ${nm}.${ext}`, blob: await encodeAudio(bufs[i], enc, (f) => setProg(0.7 + ((i + f) / ids.length) * 0.28)) });
        }
        if (zip) { const z = await makeZip(files); download(z, `${base} - stems.zip`); }
        else for (const f of files) { download(f.blob, f.name); await new Promise((res) => setTimeout(res, 350)); }
        const total = files.reduce((a, f) => a + f.blob.size, 0);
        setResult(`✓ ${files.length} stems${zip ? ' en ZIP' : ''} · ${bufs[0].duration.toFixed(1)} s cada uno · ${(total / 1048576).toFixed(2)} MB · pico ${gainToDb(pk).toFixed(1)} dBFS · ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        toast('Exportación de stems completada');
      }
    } catch (e: any) { setResult('Error: ' + (e?.message ?? e)); }
    setProg(null);
  };

  return (
    <Window id="export" title="Exportar audio" icon={Icon.export} minW={420} minH={300}>
      <div className="form export-form">
        <label>Qué exportar</label>
        <span style={{ display: 'flex', gap: 6 }}>
          <select className="sel" value={mode} onChange={(e) => setMode(e.target.value as any)}>
            <option value="song">Canción completa</option>
            <option value="pattern">Patrón actual</option>
            <option value="loop" disabled={!loopOn}>Sección en bucle{loopOn ? '' : ' (no definida)'}</option>
            <option value="section" disabled={!markers.length}>Sección entre marcadores{markers.length ? '' : ' (sin marcadores)'}</option>
          </select>
          {mode === 'section' && <select className="sel" value={mk?.id} onChange={(e) => setMarkerId(e.target.value)}>{markers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>}
          <span className="lbl">{seconds.toFixed(1)} s + {tail} s de cola</span>
        </span>
        <label>Formato</label>
        <select className="sel" value={fmt} onChange={(e) => setFmt(e.target.value as ExportFormat)}>
          <option value="wav">WAV (sin pérdida)</option><option value="mp3">MP3 (LAME)</option><option value="ogg">OGG Vorbis</option>
        </select>
        {fmt === 'wav' && <><label>Profundidad de bits</label>
          <select className="sel" value={bits} onChange={(e) => setBits(+e.target.value as any)}><option value={16}>16 bits PCM</option><option value={24}>24 bits PCM</option><option value={32}>32 bits float</option></select></>}
        {fmt === 'mp3' && <><label>Calidad MP3</label>
          <span style={{ display: 'flex', gap: 6 }}>
            <select className="sel" value={mp3Mode} onChange={(e) => setMp3Mode(e.target.value as any)}><option value="cbr">Bitrate constante (CBR)</option><option value="vbr">Variable (VBR)</option></select>
            {mp3Mode === 'cbr'
              ? <select className="sel" value={mp3Bitrate} onChange={(e) => setMp3Bitrate(+e.target.value as any)}>{MP3_BITRATES.map((b) => <option key={b} value={b}>{b} kbps</option>)}</select>
              : <select className="sel" value={mp3Vbr} onChange={(e) => setMp3Vbr(+e.target.value)}>{[0, 1, 2, 3, 4, 5, 6].map((q) => <option key={q} value={q}>V{q}{q === 0 ? ' (máxima)' : q === 2 ? ' (≈190 kbps)' : ''}</option>)}</select>}
          </span></>}
        {fmt === 'ogg' && <><label>Calidad Vorbis</label>
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="range" min={-1} max={10} step={1} value={oggQ} onChange={(e) => setOggQ(+e.target.value)} style={{ width: 140 }} />
            <span className="lbl">q{oggQ} · ≈{oggKbps(oggQ)} kbps</span>
          </span></>}
        <label>Frecuencia de muestreo</label>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <select className="sel" value={sr} onChange={(e) => setSr(+e.target.value)}>{[44100, 48000, 88200, 96000].map((x) => <option key={x} value={x}>{x} Hz</option>)}</select>
          {fmt === 'mp3' && sr > 48000 && <span className="lbl">MP3 no admite {sr} Hz: se guardará a 48000 Hz</span>}
        </span>
        <label>Cola (reverb / delay)</label>
        <input type="number" min={0} max={20} step={0.5} value={tail} onChange={(e) => setTail(Math.max(0, Math.min(20, +e.target.value)))} />
        <label>Normalizar a -0.2 dB</label>
        <input type="checkbox" checked={norm} onChange={(e) => setNorm(e.target.checked)} />
        <label>Stems (pistas separadas)</label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={stems} onChange={(e) => setStems(e.target.checked)} /> un archivo por pista del mixer (post-fader, con efectos y envíos)</label>
        {stems && <>
          <label>Pistas</label>
          <div className="stem-list">
            <label className="stem"><input type="checkbox" checked={stemMaster} onChange={(e) => setStemMaster(e.target.checked)} /> <b>Master</b> (mezcla completa)</label>
            {inserts.map((m) => (
              <label key={m.id} className={`stem ${used.has(m.id) ? '' : 'unused'}`}>
                <input type="checkbox" checked={sel.includes(m.id)} onChange={(e) => setStemSel(e.target.checked ? [...sel, m.id].sort((x, y) => x - y) : sel.filter((x) => x !== m.id))} />
                <span className="sw" style={{ background: m.color }} />{m.id} · {m.name}{used.has(m.id) ? '' : ' (vacía)'}
              </label>
            ))}
            <span style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <button className="tbtn" onClick={() => setStemSel(inserts.filter((m) => used.has(m.id)).map((m) => m.id))}>Sólo las usadas</button>
              <button className="tbtn" onClick={() => setStemSel(inserts.map((m) => m.id))}>Todas</button>
              <button className="tbtn" onClick={() => setStemSel([])}>Ninguna</button>
            </span>
          </div>
          <label>Empaquetar</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={zip} onChange={(e) => setZip(e.target.checked)} /> en un único archivo ZIP</label>
        </>}
      </div>
      <div style={{ padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {prog != null && <div className="progress"><div style={{ width: `${prog * 100}%` }} /></div>}
        <button className="tbtn on" style={{ height: 28 }} disabled={prog != null} onClick={go}>
          {prog != null ? 'Renderizando…' : stems ? `Renderizar ${sel.length + (stemMaster ? 1 : 0)} stems (${ext.toUpperCase()})` : `Renderizar y descargar ${ext.toUpperCase()}`}
        </button>
        {result && <div style={{ color: result.startsWith('✓') ? '#b6e08a' : '#ff8a80', fontSize: 10.5 }}>{result}</div>}
      </div>
    </Window>
  );
}

/** Audio de escritorio: motor nativo, tipo de dispositivo (ASIO, WASAPI, CoreAudio, ALSA, JACK…), E/S, frecuencia y buffer. */
function AudioDeviceSection() {
  const dev = nativeEngine.useAudioDevice();
  const prefs = useStore((s) => s.prefs);
  const nat = useNative();
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (nat.available && !dev.types.length) void nativeEngine.listDevices().catch(() => {}); }, [nat.available]);
  if (!nat.available) return (
    <>
      <label>Motor de audio</label>
      <span className="lbl">Web Audio (versión web: el motor nativo con ASIO/WASAPI/CoreAudio/JACK está en la app de escritorio)</span>
    </>
  );
  const cur = dev.current;
  const type = dev.types.find((t) => t.name === (dev.settings.type ?? cur?.type)) ?? dev.types[0];
  const apply = async (patch: Partial<typeof dev.settings>) => {
    setBusy(true);
    try { await nativeEngine.openDevice(patch); if (engine.backend !== 'native') engine.setBackend('native'); hint('Dispositivo de audio aplicado'); }
    catch (e: any) { toast('No se pudo abrir el dispositivo: ' + (e?.message ?? e)); }
    finally { setBusy(false); void nativeEngine.listDevices().catch(() => {}); }
  };
  const m = dev.meters;
  const sr = cur?.sampleRate ?? 48000;
  const outLatMs = cur ? (((cur.bufferSize ?? 0) + (cur.outputLatency ?? 0)) / sr) * 1000 : 0;
  return (
    <>
      <label title="Motor nativo: el audio lo procesa pulsar-host (JUCE) con el driver elegido. Web Audio: el de Chromium">Motor de audio</label>
      <select className="sel" value={prefs.audioBackend} disabled={busy} onChange={async (e) => {
        const v = e.target.value as typeof prefs.audioBackend;
        setState({ prefs: { ...getState().prefs, audioBackend: v } });
        if (v === 'web') { engine.setBackend('web'); await nativeEngine.closeDevice().catch(() => {}); } else await apply({});
      }}>
        <option value="auto">Nativo (JUCE) si está disponible</option>
        <option value="native">Nativo (JUCE)</option>
        <option value="web">Web Audio (Chromium)</option>
      </select>
      {prefs.audioBackend !== 'web' && <>
        <label>Tipo de dispositivo</label>
        <select className="sel" value={type?.name ?? ''} disabled={busy} onChange={(e) => void apply({ type: e.target.value, output: undefined, input: undefined })}>
          {dev.types.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
        <label>Salida</label>
        <select className="sel" value={cur?.output ?? ''} disabled={busy} onChange={(e) => void apply({ output: e.target.value })}>
          {(type?.outputs ?? []).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <label>Entrada (grabación)</label>
        <select className="sel" value={cur?.input ?? ''} disabled={busy} onChange={(e) => void apply({ input: e.target.value })}>
          <option value="">(ninguna)</option>
          {(type?.inputs ?? []).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <label>Frecuencia de muestreo</label>
        <select className="sel" value={cur?.sampleRate ?? ''} disabled={busy} onChange={(e) => void apply({ sampleRate: +e.target.value })}>
          {(cur?.rates ?? []).map((r) => <option key={r} value={r}>{r} Hz</option>)}
        </select>
        <label title="Más pequeño = menos latencia; más grande = más estable">Tamaño de buffer</label>
        <select className="sel" value={cur?.bufferSize ?? ''} disabled={busy} onChange={(e) => void apply({ bufferSize: +e.target.value })}>
          {(cur?.sizes ?? []).map((b) => <option key={b} value={b}>{b} muestras ({((b / sr) * 1000).toFixed(1)} ms)</option>)}
        </select>
        <label>Estado</label>
        <span className="lbl">{dev.error ? `error: ${dev.error}` : cur?.open ? `${engine.backend === 'native' ? 'activo' : 'abierto'} · salida ≈ ${outLatMs.toFixed(1)} ms${m ? ` · CPU ${(m.load * 100).toFixed(0)}% · cortes ${m.xruns}${m.noteLat != null ? ` · última nota en vivo ${m.noteLat.toFixed(1)} ms (medida)` : ''}` : ''}` : 'cerrado'}</span>
        {cur?.hasControlPanel && <><label /><button className="tbtn" onClick={() => void nativeEngine.showControlPanel().catch((e) => toast(String(e?.message ?? e)))}>Panel del driver (ASIO)</button></>}
      </>}
    </>
  );
}

export function PrefsWindow() {
  const prefs = useStore((s) => s.prefs);
  const set = (patch: Partial<typeof prefs>) => setState({ prefs: { ...getState().prefs, ...patch } });
  return (
    <Window id="prefs" title="Preferencias" icon={Icon.gear} minW={380}>
      <div className="form">
        <AudioDeviceSection />
        <label title="Más alto = más estable, más bajo = respuesta más inmediata">Ventana del planificador de audio (ms)</label>
        <input type="number" min={40} max={400} step={10} value={prefs.lookaheadMs} onChange={(e) => set({ lookaheadMs: Math.max(40, Math.min(400, +e.target.value)) })} />
        <label>Autoguardado cada (s, 0 = desactivado)</label>
        <input type="number" min={0} max={600} step={5} value={prefs.autosaveSec} onChange={(e) => set({ autosaveSec: Math.max(0, +e.target.value) })} />
        <label>Volumen del metrónomo</label>
        <input type="range" min={0} max={1} step={0.01} value={prefs.metronomeVol} onChange={(e) => set({ metronomeVol: +e.target.value })} />
        <label>Escala de la interfaz</label>
        <select className="sel" value={prefs.uiScale} onChange={(e) => set({ uiScale: +e.target.value })}>{[0.85, 0.9, 1, 1.1, 1.25, 1.4].map((x) => <option key={x} value={x}>{Math.round(x * 100)}%</option>)}</select>
        <label>Seguir el cabezal durante la reproducción</label>
        <input type="checkbox" checked={prefs.followPlayhead} onChange={(e) => set({ followPlayhead: e.target.checked })} />
        <label>Mostrar ayudas en la barra de pistas</label>
        <input type="checkbox" checked={prefs.showHints} onChange={(e) => set({ showHints: e.target.checked })} />
        <label />
        <button className="tbtn" onClick={() => setState({ prefs: DEFAULT_PREFS })}>Restablecer valores</button>
      </div>
    </Window>
  );
}

export function HistoryWindow() {
  const rawPast = useStore((s) => s.past);
  const project = useStore((s) => s.project);
  const past = prunePast(rawPast, project); // sin el último gesto si no cambió nada
  const future = useStore((s) => s.future);
  return (
    <Window id="history" title="Historial de acciones" icon={Icon.history} minW={220}>
      <div className="list">
        <div className="li" onClick={() => jumpHistory(0)} style={{ color: '#8d989f' }}>— Estado inicial —</div>
        {past.map((h, i) => <div key={i} className={`li ${i === past.length - 1 ? 'cur' : ''}`} onClick={() => jumpHistory(i + 1)} title="Clic para volver a este punto">{i + 1}. {h.label}</div>)}
        {future.map((h, i) => <div key={'f' + i} className="li fut" title="Rehacer (Ctrl+Y)">{past.length + i + 1}. {h.label}</div>)}
      </div>
      <div className="statusbar">{past.length} pasos · {future.length} para rehacer</div>
    </Window>
  );
}

const SHORTCUTS: [string, string][] = [
  ['Espacio', 'Reproducir / detener (vuelve al inicio)'], ['Ctrl+Espacio', 'Reproducir / pausa'], ['Fin', 'Detener'], ['L', 'Alternar modo PAT / SONG'], ['R', 'Armar grabación'], ['Ctrl+M', 'Metrónomo'],
  ['F5 / F6 / F7 / F9', 'Playlist / Channel Rack / Piano Roll / Mixer'], ['Alt+F8', 'Browser'], ['Alt+K', 'Teclado de piano en pantalla'], ['F10', 'Preferencias'], ['F1', 'Esta ayuda'],
  ['F4', 'Patrón nuevo'], ['F2', 'Renombrar patrón'], ['+ / - (teclado numérico)', 'Patrón siguiente / anterior'],
  ['Ctrl+N / Ctrl+O / Ctrl+S', 'Nuevo / abrir / guardar'], ['Ctrl+Shift+S', 'Guardar como'], ['Ctrl+R', 'Exportar WAV'], ['Ctrl+I', 'Importar audio'],
  ['Ctrl+Z / Ctrl+Y', 'Deshacer / rehacer'],
  ['P / B / E / C / D / T', 'Herramientas: lápiz / pincel / selección / cortar / borrar / mute'],
  ['Ctrl+A / Ctrl+C / Ctrl+X / Ctrl+V', 'Seleccionar todo / copiar / cortar / pegar (Piano Roll)'],
  ['Ctrl+B', 'Duplicar selección (Piano Roll y Playlist)'], ['Supr', 'Eliminar selección'],
  ['↑ / ↓  (Ctrl: octava)', 'Transponer notas seleccionadas'], ['← / →', 'Mover notas según el snap'], ['Ctrl+Q', 'Cuantizar'],
  ['Z S X D C V G B H N J M · Q 2 W 3 E R 5 T 6 Y 7 U', 'Teclado de PC como piano (con grabación armada graba notas)'],
  ['Ctrl+rueda', 'Zoom horizontal'], ['Alt+rueda', 'Zoom vertical'], ['Shift+rueda', 'Desplazamiento horizontal'],
  ['Clic der.', 'Borrar notas/clips · menús contextuales en nombres, knobs, regla, pistas'],
  ['Ctrl+arrastrar', 'Selección por recuadro'], ['Shift+Ctrl+arrastrar', 'Duplicar al mover'], ['Alt mientras arrastras', 'Desactivar snap'],
  ['Ctrl+clic / doble clic en knob', 'Restablecer valor'],
];

export function ShortcutsWindow() {
  return (
    <Window id="shortcuts" title="Atajos de teclado" icon={Icon.gear} minW={360}>
      <div className="list">
        {SHORTCUTS.map(([k, d]) => <div key={k} className="li" style={{ height: 'auto', minHeight: 22, padding: '3px 8px' }}><span className="kbd">{k}</span><span>{d}</span></div>)}
      </div>
    </Window>
  );
}
