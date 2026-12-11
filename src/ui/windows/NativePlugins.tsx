// Navegador de plugins nativos (VST3/AU) y ventana de cada instancia (parámetros, editor, automatización).
import { useMemo, useState } from 'react';
import { useStore, getState, openWindow, hint, toast } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { showMenu } from '../dialog';
import { useNative, scanPlugins, setNativeParam, openEditor, closeEditor, liveInstance, LIVE_B, LIVE_D, LIVE_SR_HINT } from '../../native/native';
import { addNativeInstrument, insertNativeEffect, createAutomation } from '../../state/actions';
import { engine } from '../../audio/engine';
import type { NativePluginDesc } from '../../state/types';

function NotAvailable() {
  const n = useNative();
  if (!n.desktop) {
    return (
      <div className="native-na">
        <b>Los plugins VST3 / AU sólo funcionan en la app de escritorio.</b>
        <p>La versión web de Pulsar Studio no puede cargar plugins nativos: el navegador no permite ejecutar código de plugins instalados en tu equipo. Abre el proyecto en la app de escritorio (Electron) con el componente <code>pulsar-host</code> para usarlos. Los proyectos que ya tienen plugins se abren igual aquí: esos canales y efectos quedan en silencio, sin perder sus ajustes.</p>
      </div>
    );
  }
  return (
    <div className="native-na">
      <b>No se pudo iniciar el host de plugins (pulsar-host).</b>
      <p>{n.error || 'Comprobando…'}</p>
      <p>Compílalo con <code>cmake -S native -B native/build -DJUCE_DIR=…</code> (ver README) o define la variable <code>PULSAR_HOST</code> con la ruta del ejecutable.</p>
    </div>
  );
}

export function NativeBrowserWindow() {
  const n = useNative();
  const [q, setQ] = useState('');
  const [path, setPath] = useState('');
  const mixer = useStore((s) => s.project.mixer);
  const [track, setTrack] = useState(1);
  const list = useMemo(() => n.list.filter((d) => (d.name + ' ' + d.manufacturer + ' ' + d.category).toLowerCase().includes(q.toLowerCase())), [n.list, q]);
  const inst = list.filter((d) => d.isInstrument), fx = list.filter((d) => !d.isInstrument);
  const add = (d: NativePluginDesc) => {
    if (d.isInstrument) { addNativeInstrument(d); openWindow('channelRack'); toast(`${d.name} añadido al Channel Rack`); }
    else { const id = insertNativeEffect(track, d); if (id) toast(`${d.name} insertado en ${mixer.find((m) => m.id === track)?.name}`); }
  };
  const row = (d: NativePluginDesc) => (
    <div key={d.id} className="nrow" onDoubleClick={() => add(d)} onMouseEnter={() => hint(`${d.name} · ${d.manufacturer} · ${d.format} ${d.version} · ${d.fileOrIdentifier}`)}
      onContextMenu={(e) => { e.preventDefault(); showMenu(e, d.isInstrument
        ? [{ label: 'Añadir al Channel Rack', action: () => add(d) }]
        : mixer.map((m) => ({ label: `Insertar en ${m.id === 0 ? 'Master' : `${m.id} · ${m.name}`}`, action: () => { insertNativeEffect(m.id, d); } }))); }}>
      <span className="nname">{d.name}</span><span className="nman">{d.manufacturer}</span><span className="nfmt">{d.format}</span>
      <button className="tbtn" onClick={() => add(d)}>{d.isInstrument ? 'Añadir' : 'Insertar'}</button>
    </div>
  );
  return (
    <Window id="nativeBrowser" title="Plugins nativos (VST3 / AU)" icon={Icon.gear} minW={520} minH={320}>
      {!n.available ? <NotAvailable /> : (
        <div className="native-browser">
          <div className="toolbar">
            <button className="tbtn on" disabled={n.scanning} onClick={() => void scanPlugins().catch((e) => toast('Error al escanear: ' + e.message))}>{n.scanning ? 'Escaneando…' : 'Escanear plugins'}</button>
            <input className="search" placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            <span className="lbl">{n.info ? `${n.info.formats.join(' + ')} · ${n.info.juce}` : ''}</span>
          </div>
          {n.progress && <div className="lbl" style={{ padding: '0 8px' }}>{n.progress.done + 1}/{n.progress.total} · {n.progress.file}</div>}
          <div className="nfolders">
            <span className="lbl">Carpetas extra:</span>
            {n.extraPaths.map((p) => <span key={p} className="chip" title="Quitar" onClick={() => useNative.setState({ extraPaths: n.extraPaths.filter((x) => x !== p) })}>{p} ×</span>)}
            <input className="search" placeholder="/ruta/a/plugins" value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && path.trim()) { if (!n.extraPaths.includes(path.trim())) useNative.setState({ extraPaths: [...n.extraPaths, path.trim()] }); setPath(''); } }} />
          </div>
          <div className="nlists">
            <div className="ncol">
              <div className="phead">INSTRUMENTOS ({inst.length})</div>
              {inst.map(row)}
              {!inst.length && <div className="lbl" style={{ padding: 6 }}>{n.list.length ? 'Ninguno coincide' : 'Pulsa «Escanear plugins»'}</div>}
            </div>
            <div className="ncol">
              <div className="phead" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>EFECTOS ({fx.length}) <span style={{ flex: 1 }} />insertar en
                <select className="sel" value={track} onChange={(e) => setTrack(+e.target.value)}>{mixer.map((m) => <option key={m.id} value={m.id}>{m.id === 0 ? 'Master' : `${m.id} · ${m.name}`}</option>)}</select></div>
              {fx.map(row)}
              {!fx.length && <div className="lbl" style={{ padding: 6 }}>{n.list.length ? 'Ninguno coincide' : 'Pulsa «Escanear plugins»'}</div>}
            </div>
          </div>
          {n.failed.length > 0 && <div className="lbl" style={{ padding: '4px 8px' }} title={n.failed.join('\n')}>{n.failed.length} archivo(s) no se pudieron cargar al escanear</div>}
        </div>
      )}
    </Window>
  );
}

export function NativePluginWindow({ id }: { id: string }) {
  const ref = id.slice(6);
  const pi = useStore((s) => s.project.plugins.find((x) => x.id === ref));
  const where = useStore((s) => {
    const ch = s.project.channels.find((c) => c.kind === 'plugin' && c.pluginRef === ref);
    if (ch) return `Canal «${ch.name}»`;
    for (const m of s.project.mixer) { const i = m.fx.findIndex((f) => f?.pluginRef === ref); if (i >= 0) return `${m.id === 0 ? 'Master' : m.name} · slot ${i + 1}`; }
    return 'sin uso';
  });
  const n = useNative();
  const [q, setQ] = useState('');
  if (!pi) return <Window id={id} title="Plugin eliminado" plugin><div className="plugin">Este plugin ya no está en el proyecto.</div></Window>;
  const params = (n.params[ref] ?? []).filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
  const status = n.status[ref];
  const lat = n.latency[ref] ?? 0;
  const lb = engine.graph?.bridgeInfo(ref);
  const sr = engine.ctx?.sampleRate ?? LIVE_SR_HINT.v;
  const bridgeLat = lb ? lb.B * lb.D : LIVE_B * LIVE_D;
  const ensure = () => { engine.ensure(); void liveInstance(ref, LIVE_SR_HINT.v); };
  return (
    <Window id={id} plugin icon={Icon.gear} minW={460} minH={260}
      title={<>{pi.name} <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {pi.format} {pi.kind === 'instrument' ? 'instrumento' : 'efecto'} · {where}</span></>}>
      {!n.available ? <NotAvailable /> : (
        <div className="native-inst">
          <div className="toolbar">
            {n.editorOpen[ref]
              ? <button className="tbtn" onClick={() => void closeEditor(ref)}>Cerrar interfaz del plugin</button>
              : <button className="tbtn on" disabled={status === 'error'} onClick={() => { ensure(); void openEditor(ref).catch((e) => toast('No se pudo abrir la interfaz: ' + e.message)); }}>Abrir interfaz del plugin</button>}
            <input className="search" placeholder="Buscar parámetro…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
            <span className="lbl">{status === 'loading' ? 'cargando…' : status === 'error' ? `error: ${n.statusMsg[ref]}` : status === 'ready' ? `${(n.params[ref] ?? []).length} parámetros · puente ${bridgeLat} muestras (${((bridgeLat / sr) * 1000).toFixed(1)} ms)${lb?.direct ? ' directo' : ''}${lat ? ` + plugin ${lat}` : ''}${pi.kind === 'effect' ? ' · compensada en el mixer' : ' · las notas programadas suenan a tiempo'}` : ''}</span>
            {!status && <button className="tbtn" onClick={ensure}>Cargar</button>}
          </div>
          <div className="nparams">
            {params.map((p) => (
              <div key={p.index} className="nparam" onContextMenu={(e) => { e.preventDefault(); showMenu(e, [
                { label: p.name, disabled: true }, { separator: true },
                { label: 'Crear clip de automatización', disabled: !p.automatable, action: () => createAutomation(`pl:${ref}:${p.index}`) },
                { label: 'Valor por defecto', action: () => void setNativeParam(ref, p.index, p.def) },
              ]); }}>
                <span className="pname" title={p.name}>{p.name}</span>
                <input type="range" min={0} max={1} step={p.steps > 1 && p.steps < 1000 ? 1 / (p.steps - 1) : 0.001} value={p.value}
                  onChange={(e) => void setNativeParam(ref, p.index, +e.target.value)} onDoubleClick={() => void setNativeParam(ref, p.index, p.def)} />
                <span className="pval">{p.text}{p.label ? ` ${p.label}` : ''}</span>
              </div>
            ))}
            {status === 'ready' && !params.length && <div className="lbl" style={{ padding: 8 }}>Sin parámetros{q ? ' que coincidan' : ''}.</div>}
          </div>
        </div>
      )}
    </Window>
  );
}

/** Lista de efectos nativos para el menú de un slot del mixer. */
export function nativeFxMenu(track: number, slot: number) {
  const n = useNative.getState();
  if (!n.available) return [{ label: n.desktop ? 'Plugin nativo: host no disponible' : 'Plugins VST3/AU: sólo en la app de escritorio', disabled: true }];
  const fx = n.list.filter((d) => !d.isInstrument);
  return [{ label: 'Plugin nativo (VST3/AU)', submenu: fx.length ? fx.map((d) => ({ label: `${d.name} · ${d.manufacturer}`, action: () => insertNativeEffect(track, d, slot) })) : [{ label: 'Escanea plugins primero…', action: () => openWindow('nativeBrowser') }] }];
}
export function nativeInstrumentMenu() {
  const n = useNative.getState();
  if (!n.available) return [{ label: n.desktop ? 'Instrumento nativo: host no disponible' : 'Instrumentos VST3/AU: sólo en la app de escritorio', disabled: true }];
  const ins = n.list.filter((d) => d.isInstrument);
  return [{ label: 'Instrumento nativo (VST3/AU)', submenu: ins.length ? ins.map((d) => ({ label: `${d.name} · ${d.manufacturer}`, action: () => { addNativeInstrument(d); } })) : [{ label: 'Escanea plugins primero…', action: () => openWindow('nativeBrowser') }] }];
}
void getState;
