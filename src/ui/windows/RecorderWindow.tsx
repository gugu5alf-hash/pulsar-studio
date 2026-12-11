import { useEffect, useRef } from 'react';
import { useStore, getState, setState, hint } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { Knob } from '../components/Controls';
import { useRec, recorder } from '../../audio/recorder';
import { engine } from '../../audio/engine';
import { useTicker } from '../ticker';
import { gainToDb } from '../../util/misc';
import { useAudioDevice } from '../../native/engineNative';
import { cmd } from '../commands';

export function RecorderWindow() {
  const r = useRec();
  const dev = useAudioDevice((d) => d.current);
  const native = useStore(() => engine.backend === 'native');
  const tracks = useStore((s) => s.project.tracks);
  const prefs = useStore((s) => s.prefs);
  const open = useStore((s) => s.windows.recorder?.open);
  const meterRef = useRef<HTMLDivElement>(null);
  const waveRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (open) void recorder.refreshDevices(); }, [open]);
  useEffect(() => { recorder.applyMonitor(); }, [r.monitor, r.track, tracks]);

  useTicker(() => {
    const el = meterRef.current;
    if (el && (recorder.anL || recorder.nativeOpen)) {
      const [l, rr] = recorder.meter();
      const w = (v: number) => `${Math.max(0, Math.min(1, (gainToDb(v) + 60) / 60)) * 100}%`;
      (el.children[0].firstChild as HTMLElement).style.width = w(l);
      (el.children[1].firstChild as HTMLElement).style.width = w(rr);
    }
    const c = waveRef.current;
    if (c && (r.status === 'recording' || r.status === 'paused' || r.status === 'ready')) {
      const W = (c.width = c.clientWidth), H = (c.height = c.clientHeight);
      const g = c.getContext('2d')!;
      g.fillStyle = '#151a1d'; g.fillRect(0, 0, W, H);
      g.strokeStyle = '#2a3237'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
      const pk = recorder.peaks;
      const n = Math.max(W, pk.length);
      g.fillStyle = r.status === 'recording' ? '#ff7a6f' : '#7fc4e8';
      for (let x = 0; x < W; x++) {
        const i = Math.floor((x / W) * n);
        const v = pk[i] ?? 0;
        if (i >= pk.length) break;
        g.fillRect(x, H / 2 - v * H * 0.48, 1, Math.max(1, v * H * 0.96));
      }
    }
  }, [r.status]);

  const isRec = r.status === 'recording' || r.status === 'countin';
  const ctx = engine.ctx;
  return (
    <Window id="recorder" title="Grabación de audio" icon={Icon.rec} minW={520} minH={330}>
      <div className="toolbar">
        <button className={`tbtn red ${isRec ? 'on' : ''}`} title="Grabar (sincronizado con el transporte)" onClick={() => recorder.record()}>{Icon.rec} Grabar</button>
        <button className="tbtn" title="Pausar: guarda la toma; Grabar continúa desde la posición actual" disabled={r.status !== 'recording'} onClick={() => recorder.pause()}>{Icon.pause} Pausa</button>
        <button className="tbtn" title="Detener y crear el clip en la Playlist" disabled={!isRec} onClick={() => recorder.stop()}>{Icon.stop} Detener</button>
        <div className="sep" />
        {r.status === 'closed' || r.status === 'error'
          ? <button className="tbtn" onClick={() => recorder.open()}>Activar entrada</button>
          : <button className="tbtn" onClick={() => recorder.close()}>Cerrar entrada</button>}
        <span style={{ flex: 1 }} />
        <span className="lbl" style={{ color: r.status === 'error' ? '#ff8a80' : isRec ? '#ff7a6f' : '#aab4bb' }}>
          {{ closed: 'Entrada cerrada', opening: 'Abriendo entrada…', ready: 'Lista', countin: `Cuenta atrás: ${r.countdown}`, recording: `● Grabando ${r.takeSeconds.toFixed(1)} s`, paused: 'En pausa', error: r.error }[r.status]}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 10, padding: 8, flex: 1, minHeight: 0 }}>
        <div className="form" style={{ padding: 0, gridTemplateColumns: 'auto 1fr', alignContent: 'start', width: 330 }}>
          <label>Dispositivo</label>
          {native ? <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <span className="lbl" title="Motor nativo: la entrada es la del dispositivo de audio">{dev?.input ? `${dev.type} · ${dev.input} (${dev.inputChannels ?? 0} canales)` : 'sin entrada'}</span>
            <button className="tbtn" onClick={() => cmd.win('prefs')}>Cambiar…</button>
          </div> : <select className="sel" value={r.deviceId} disabled={isRec} onChange={(e) => { useRec.setState({ deviceId: e.target.value }); if (r.status !== 'closed') recorder.open(); }}>
            <option value="default">Predeterminado del sistema</option>
            {r.devices.filter((d) => d.deviceId !== 'default').map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
          </select>}
          <label>Canales</label>
          <select className="sel" value={r.channels} disabled={isRec} onChange={(e) => { useRec.setState({ channels: +e.target.value as 1 | 2 }); if (r.status !== 'closed') recorder.open(); }}>
            <option value={1}>Mono</option><option value={2}>Estéreo</option>
          </select>
          <label>Frecuencia</label>
          {native ? <span className="lbl">{dev?.sampleRate ?? '—'} Hz · buffer {dev?.bufferSize ?? '—'} (en Preferencias)</span> : <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <select className="sel" value={prefs.sampleRate} disabled={isRec} onChange={(e) => setState({ prefs: { ...getState().prefs, sampleRate: +e.target.value } })}>
              <option value={0}>Sistema</option>{[44100, 48000, 88200, 96000].map((x) => <option key={x} value={x}>{x} Hz</option>)}
            </select>
            {ctx && (prefs.sampleRate || ctx.sampleRate) !== ctx.sampleRate && <button className="tbtn" onClick={async () => { const wasOpen = r.status !== 'closed'; recorder.close(); recorder.moduleLoaded = false; await engine.restart(); if (wasOpen) await recorder.open(); hint(`Motor reiniciado a ${engine.ctx?.sampleRate} Hz`); }}>Aplicar</button>}
            <span className="lbl">{ctx ? `${ctx.sampleRate} Hz` : ''}</span>
          </div>}
          <label>Pista destino</label>
          <select className="sel" value={r.track} disabled={isRec} onChange={(e) => useRec.setState({ track: +e.target.value })}>
            {tracks.map((t, i) => <option key={i} value={i}>{i + 1} · {t.name}</option>)}
          </select>
          <label>Monitorizar</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={r.monitor} onChange={(e) => useRec.setState({ monitor: e.target.checked })} /> por mixer {tracks[r.track]?.mixer === 0 ? 'Master' : tracks[r.track]?.mixer} (con efectos)</label>
          <label>Cuenta atrás</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={r.countIn} onChange={(e) => useRec.setState({ countIn: e.target.checked })} /> 1 compás de metrónomo</label>
          <label>Latencia</label>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="number" style={{ width: 60, height: 20, background: '#1d2226', border: '1px solid #15191b', color: '#fff' }} value={prefs.latencyMs < 0 ? '' : prefs.latencyMs} placeholder="auto"
              onChange={(e) => setState({ prefs: { ...getState().prefs, latencyMs: e.target.value === '' ? -1 : Math.max(0, +e.target.value) } })} />
            <span className="lbl">ms {prefs.latencyMs < 0 && (ctx || native) ? `(auto ≈ ${Math.round(recorder.latencySeconds() * 1000)} ms)` : ''}</span>
          </div>
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Knob name="Ganancia de entrada" label="GAIN" value={r.gainDb} min={-24} max={24} def={0} bipolar size={34} fmt={(v) => `${v.toFixed(1)} dB`} onChange={(v) => recorder.setGain(v)} />
            <div ref={meterRef} style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
              {[0, 1].map((i) => <div key={i} style={{ height: 9, background: '#15191b', borderRadius: 2, overflow: 'hidden' }}><div style={{ height: '100%', width: 0, background: 'linear-gradient(90deg,#6cc644 0%,#b7e04a 70%,#f2c94a 85%,#e2544d 100%)', backgroundSize: '100% 100%' }} /></div>)}
            </div>
            <div className={`clipled ${r.clip ? 'on' : ''}`} style={{ width: 16, height: 16 }} title="Clipping de entrada (clic para reiniciar)" onClick={() => useRec.setState({ clip: false })} />
          </div>
          <canvas ref={waveRef} className="fxdisplay" style={{ width: '100%', flex: 1, minHeight: 80 }} />
          {r.status === 'countin' && <div style={{ textAlign: 'center', fontSize: 40, color: '#ffbb6e', fontFamily: 'var(--mono)' }}>{r.countdown}</div>}
          <div className="lbl" style={{ fontSize: 10 }}>La toma se añade como clip de audio en la pista destino, en la posición en que empezó a grabar (compensando {r.latencyMs || '—'} ms de latencia). Puedes grabar mientras suena la canción.</div>
        </div>
      </div>
    </Window>
  );
}
