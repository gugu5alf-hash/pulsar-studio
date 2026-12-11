import { useEffect } from 'react';
import { useStore, mutate } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { useMidi, initMidi, isInputEnabled, setInputEnabled, enableAllInputs, cancelLearn, startLearn } from '../../midi/midi';
import { resolveTarget } from '../../audio/params';

export function MidiWindow() {
  const m = useMidi();
  const open = useStore((s) => s.windows.midi?.open);
  const p = useStore((s) => s.project);
  useEffect(() => { if (open) void initMidi(); }, [open]);
  const statusText = {
    idle: 'Sin inicializar', requesting: 'Solicitando acceso…', ready: 'Listo', denied: `Acceso denegado: ${m.error}`,
    unsupported: 'Este navegador no soporta Web MIDI (usa Chrome/Edge o la versión de escritorio)',
  }[m.status];
  return (
    <Window id="midi" title="Configuración MIDI" icon={Icon.piano} minW={420} minH={300}>
      <div className="toolbar">
        <span className="lbl">Estado: <b style={{ color: m.status === 'ready' ? '#9be04a' : '#ffb46e' }}>{statusText}</b></span>
        <span style={{ flex: 1 }} />
        <button className="tbtn" onClick={() => initMidi()}>Detectar dispositivos</button>
      </div>
      <div className="form" style={{ gridTemplateColumns: '1fr auto' }}>
        <label>Canal MIDI de entrada</label>
        <select className="sel" value={m.channel} onChange={(e) => useMidi.setState({ channel: +e.target.value })}>
          <option value={0}>Omni (todos)</option>
          {Array.from({ length: 16 }, (_, i) => <option key={i} value={i + 1}>Canal {i + 1}</option>)}
        </select>
        <label>Dispositivos de entrada</label>
        <button className="tbtn" onClick={enableAllInputs}>Usar todos</button>
      </div>
      <div className="list" style={{ flex: 'none', maxHeight: 130 }}>
        {m.inputs.length === 0 && <div className="li" style={{ color: '#8d989f' }}>No se detectan dispositivos MIDI. Conecta un teclado y pulsa «Detectar dispositivos».</div>}
        {m.inputs.map((d) => (
          <label key={d.id} className="li" style={{ gap: 8 }}>
            <input type="checkbox" checked={isInputEnabled(d.name)} onChange={(e) => setInputEnabled(d.name, e.target.checked)} />
            <span style={{ flex: 1 }}>{d.name}</span>
            <span style={{ color: '#8d989f' }}>{d.manufacturer}</span>
            <span style={{ color: d.state === 'connected' ? '#9be04a' : '#e2544d' }}>{d.state === 'connected' ? '● conectado' : '○ desconectado'}</span>
          </label>
        ))}
      </div>
      <div style={{ padding: '6px 10px', color: '#b6c88a', fontFamily: 'var(--mono)', fontSize: 10.5, borderTop: '1px solid #262c31' }}>
        Último evento: {m.last || '—'}
      </div>
      {m.learn && (
        <div style={{ padding: '6px 10px', background: '#4b3a22', color: '#ffd2a4', display: 'flex', gap: 8, alignItems: 'center' }}>
          MIDI Learn activo: mueve un control físico para asignarlo a «{m.learn.label}»
          <span style={{ flex: 1 }} /><button className="tbtn" onClick={cancelLearn}>Cancelar</button>
        </div>
      )}
      <div className="shead" style={{ padding: '5px 8px', fontWeight: 600, background: '#3a4248' }}>Asignaciones de controles (MIDI Learn) · se guardan con el proyecto</div>
      <div className="list">
        {p.midiMap.length === 0 && <div className="li" style={{ color: '#8d989f' }}>Sin asignaciones. Clic derecho sobre un knob o fader › MIDI Learn.</div>}
        {p.midiMap.map((mm) => (
          <div key={mm.target} className="li">
            <span className="kbd">CC {mm.cc}</span>
            <span style={{ color: '#8d989f' }}>{mm.channel < 0 ? 'omni' : `canal ${mm.channel + 1}`}</span>
            <span style={{ flex: 1 }}>{resolveTarget(p, mm.target)?.label ?? `${mm.target} (no disponible)`}</span>
            <button className="minibtn" title="Volver a aprender" onClick={() => startLearn(mm.target, resolveTarget(p, mm.target)?.label ?? mm.target)}>L</button>
            <button className="minibtn" title="Cualquier canal" onClick={() => mutate('Canal de asignación', (d) => { const x = d.midiMap.find((k) => k.target === mm.target)!; x.channel = x.channel < 0 ? 0 : -1; })}>{mm.channel < 0 ? '∗' : '1'}</button>
            <button className="minibtn" title="Quitar" onClick={() => mutate('Quitar asignación MIDI', (d) => { d.midiMap = d.midiMap.filter((k) => k.target !== mm.target); })}>✕</button>
          </div>
        ))}
      </div>
    </Window>
  );
}
