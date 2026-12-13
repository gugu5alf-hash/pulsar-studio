import { useEffect, useRef, useState } from 'react';
import { useMidi } from '../midi/midi';
import { useStore, getState, setState, mutate, mutateSilent, checkpoint, hint, currentPattern } from '../state/store';
import { engine } from '../audio/engine';
import { Icon } from './components/Icons';
import { Knob, startDrag } from './components/Controls';
import { showMenu, askText, type MenuItem } from './dialog';
import { cmd } from './commands';
import { useTicker } from './ticker';
import { PPQ, STEP_TICKS, barTicks, beatTicks } from '../state/types';
import { fmtDb } from '../util/misc';
import { selectPattern } from '../state/actions';
import { SNAP_OPTIONS } from './snap';
import { ChordReadout } from './components/ChordReadout';
import { tickToBBS, timeline, bpmAt } from '../audio/tempo';

function menus(): Record<string, MenuItem[]> {
  const s = getState();
  return {
    ARCHIVO: [
      { label: 'Nuevo proyecto', shortcut: 'Ctrl+N', action: cmd.newProject },
      { label: 'Abrir…', shortcut: 'Ctrl+O', action: cmd.open },
      { label: 'Guardar', shortcut: 'Ctrl+S', action: cmd.save },
      { label: 'Guardar como…', shortcut: 'Ctrl+Shift+S', action: cmd.saveAs },
      { label: 'Guardar en biblioteca (Browser › Projects)', action: cmd.saveLibrary },
      { separator: true },
      { label: 'Grabar audio (micrófono / entrada)…', action: () => cmd.win('recorder') },
      { label: 'Importar audio (WAV, MP3, OGG, FLAC…)', shortcut: 'Ctrl+I', action: cmd.importAudio },
      { label: 'Exportar audio (WAV, MP3, OGG, stems)…', shortcut: 'Ctrl+R', action: cmd.exportWav },
      { separator: true },
      { label: 'Renombrar proyecto…', action: cmd.renameProject },
    ],
    EDITAR: [
      { label: 'Deshacer', shortcut: 'Ctrl+Z', action: cmd.undo, disabled: !s.past.length },
      { label: 'Rehacer', shortcut: 'Ctrl+Y', action: cmd.redo, disabled: !s.future.length },
      { label: 'Historial de acciones', action: () => cmd.win('history') },
    ],
    AÑADIR: [
      { label: 'Canal: Sampler', action: cmd.addSampler },
      { label: 'Canal: Tri-Synth (sintetizador)', action: cmd.addSynth },
      { label: 'Patrón nuevo', shortcut: 'F4', action: cmd.addPattern },
      { label: 'Pista de mixer', action: cmd.addMixerTrack },
      { separator: true },
      { label: 'Plugins nativos (VST3 / AU)…', action: () => cmd.win('nativeBrowser') },
    ],
    PATRONES: [
      { label: 'Nuevo patrón', shortcut: 'F4', action: cmd.addPattern },
      { label: 'Clonar patrón actual', shortcut: 'Shift+Ctrl+C', action: () => cmd.clonePattern() },
      { label: 'Renombrar patrón…', shortcut: 'F2', action: () => cmd.renamePattern() },
      { label: 'Eliminar patrón actual', action: () => cmd.deletePattern() },
      { separator: true },
      ...s.project.patterns.map((p) => ({ label: p.name, checked: p.id === s.project.currentPattern, color: p.color, action: () => selectPattern(p.id) })),
    ],
    VER: [
      { label: 'Playlist', shortcut: 'F5', checked: s.windows.playlist?.open, action: () => cmd.win('playlist') },
      { label: 'Channel Rack', shortcut: 'F6', checked: s.windows.channelRack?.open, action: () => cmd.win('channelRack') },
      { label: 'Piano Roll', shortcut: 'F7', checked: s.windows.pianoRoll?.open, action: () => cmd.win('pianoRoll') },
      { label: 'Browser', shortcut: 'Alt+F8', checked: s.browserOpen, action: cmd.toggleBrowser },
      { label: 'Mixer', shortcut: 'F9', checked: s.windows.mixer?.open, action: () => cmd.win('mixer') },
      { label: 'Teclado de piano', shortcut: 'Alt+K', checked: s.windows.keyboard?.open, action: () => cmd.win('keyboard') },
      { label: 'Historial', checked: s.windows.history?.open, action: () => cmd.win('history') },
      { separator: true },
      { label: 'Restablecer disposición de ventanas', action: cmd.resetLayout },
    ],
    OPCIONES: [
      { label: 'Preferencias…', shortcut: 'F10', action: () => cmd.win('prefs') },
      { label: 'Configuración MIDI…', action: () => cmd.win('midi') },
      { label: 'Plugins nativos (VST3 / AU)…', action: () => cmd.win('nativeBrowser') },
      { label: 'Metrónomo', checked: s.metronome, shortcut: 'Ctrl+M', action: cmd.metronome },
      { label: 'Seguir cabezal de reproducción', checked: s.prefs.followPlayhead, action: () => setState({ prefs: { ...s.prefs, followPlayhead: !s.prefs.followPlayhead } }) },
    ],
    AYUDA: [
      { label: 'Atajos de teclado', shortcut: 'F1', action: () => cmd.win('shortcuts') },
      { label: 'Acerca de Pulsar Studio', action: () => hint('Pulsar Studio 0.1 · DAW original basado en patrones · React + Web Audio') },
    ],
  };
}

function MenuBar() {
  const [open, setOpen] = useState<string | null>(null);
  const m = menus();
  return (
    <div className="menubar">
      {Object.keys(m).map((k) => (
        <span key={k} className={`mitem ${open === k ? 'open' : ''}`} onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setOpen(k); showMenu({ x: r.left, y: r.bottom + 1 }, menus()[k]);
          setTimeout(() => setOpen(null), 50);
        }}>{k}</span>
      ))}
    </div>
  );
}

function fmtPos(t: number, sig: [number, number], bt: number, br: number) {
  const bar = Math.floor(t / br) + 1;
  const beat = Math.floor((t % br) / bt) + 1;
  const step = Math.floor((t % bt) / STEP_TICKS) + 1;
  return `${bar}:${String(beat).padStart(2, '0')}:${String(step).padStart(2, '0')}`;
}

function TimeLCD() {
  const ref = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<'bbs' | 'time'>('bbs');
  useTicker((t) => {
    const p = getState().project;
    if (!ref.current) return;
    const song = getState().mode === 'song';
    if (mode === 'bbs') {
      if (song && p.sigs.length) { const b = tickToBBS(p, t); ref.current.textContent = `${b.bar + 1}:${String(b.beat + 1).padStart(2, '0')}:${String(b.step + 1).padStart(2, '0')}`; }
      else ref.current.textContent = fmtPos(t, p.timeSig, beatTicks(p), barTicks(p));
    } else {
      const sec = timeline(p, song ? 'song' : 'pattern').sec(t);
      ref.current.textContent = `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}:${String(Math.floor((sec % 1) * 100)).padStart(2, '0')}`;
    }
  }, [mode]);
  return (
    <div className="lcd" style={{ cursor: 'pointer', minWidth: 118 }} onClick={() => setMode(mode === 'bbs' ? 'time' : 'bbs')}
      onMouseEnter={() => hint('Posición de reproducción · clic: alternar compás:tiempo:step / minutos:segundos')}>
      <span className="big" ref={ref}>1:01:01</span><span className="small">{mode === 'bbs' ? 'B:S:T' : 'M:S:CS'}</span>
    </div>
  );
}

function TempoLCD() {
  const bpm = useStore((s) => s.project.bpm);
  const hasMap = useStore((s) => s.project.tempo.length > 0);
  const liveRef = useRef<HTMLSpanElement>(null);
  useTicker((t) => {
    if (!liveRef.current) return;
    const p = getState().project;
    const v = p.tempo.length && getState().mode === 'song' ? bpmAt(p, t) : p.bpm;
    liveRef.current.textContent = v.toFixed(3);
  }, []);
  const [edit, setEdit] = useState(false);
  const tapRef = useRef<number[]>([]);
  if (edit) {
    return (
      <div className="lcd tempo">
        <input autoFocus defaultValue={bpm} onBlur={(e) => { const v = parseFloat(e.target.value); if (v >= 20 && v <= 400) mutate('Tempo', (d) => { d.bpm = v; }); setEdit(false); }}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEdit(false); }} />
      </div>
    );
  }
  return (
    <div className="lcd tempo"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        checkpoint('Tempo'); const start = bpm;
        startDrag(e, (_dx, dy, ev) => { const v = Math.max(20, Math.min(400, ev.shiftKey ? Math.round((start - dy / 20) * 100) / 100 : Math.round(start - dy / 3))); mutateSilent((d) => { d.bpm = v; }); hint(`Tempo: ${v} BPM`); });
      }}
      onDoubleClick={() => setEdit(true)}
      onWheel={(e) => cmd.tempo(e.deltaY < 0 ? 1 : -1)}
      onContextMenu={(e) => { e.preventDefault(); showMenu(e, [
        { label: 'Escribir tempo…', action: async () => { const s = await askText('Tempo (BPM)', String(bpm)); const v = parseFloat(s ?? ''); if (v >= 20 && v <= 400) mutate('Tempo', (d) => { d.bpm = v; }); } },
        { label: 'Tap tempo (pulsa varias veces)', action: () => {
          const now = performance.now(); const a = tapRef.current.filter((x) => now - x < 2500); a.push(now); tapRef.current = a;
          if (a.length > 2) { const iv = (a[a.length - 1] - a[0]) / (a.length - 1); mutate('Tap tempo', (d) => { d.bpm = Math.round(60000 / iv); }); }
        } },
        { separator: true }, ...[90, 100, 120, 128, 140, 150, 174].map((v) => ({ label: `${v} BPM`, action: () => mutate('Tempo', (d) => { d.bpm = v; }) })),
      ]); }}
      onMouseEnter={() => hint(hasMap ? 'Tempo actual según el mapa de tempo · arrastrar/escribir cambia el tempo inicial · edita los cambios en la pista Tempo del Playlist' : 'Tempo · arrastrar (Shift: fino) · rueda · doble clic: escribir · clic der.: opciones')}>
      <span className="big" ref={liveRef}>{bpm.toFixed(3)}</span><span className="small">{hasMap ? 'MAP' : 'BPM'}</span>
    </div>
  );
}

function Scope() {
  const ref = useRef<HTMLCanvasElement>(null);
  const buf = useRef(new Float32Array(1024));
  useTicker(() => {
    const c = ref.current; const an = engine.analyser;
    if (!c) return;
    const g = c.getContext('2d')!;
    const W = c.width, H = c.height;
    g.fillStyle = '#121619'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#2a3236'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
    if (!an) return;
    an.getFloatTimeDomainData(buf.current);
    g.strokeStyle = '#ffb46e'; g.lineWidth = 1.2; g.beginPath();
    const d = buf.current; let pk = 0;
    for (let i = 0; i < W; i++) { const v = d[Math.floor((i / W) * d.length)]; pk = Math.max(pk, Math.abs(v)); const y = H / 2 - v * H * 0.45; i ? g.lineTo(i, y) : g.moveTo(i, y); }
    g.stroke();
    g.fillStyle = pk > 1 ? '#e2544d' : '#6cc644'; g.fillRect(W - 4, H - Math.min(1, pk) * H, 4, Math.min(1, pk) * H);
  });
  return <canvas className="scope" ref={ref} width={110} height={38} onMouseEnter={() => hint('Osciloscopio de la salida master')} />;
}

function MidiLed() {
  const act = useMidi((m) => m.activity);
  const status = useMidi((m) => m.status);
  const learn = useMidi((m) => m.learn);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = ref.current; if (!el || !act) return; el.style.background = '#9be04a'; el.style.boxShadow = '0 0 6px #9be04a'; const t = setTimeout(() => { el.style.background = ''; el.style.boxShadow = ''; }, 90); return () => clearTimeout(t); }, [act]);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, cursor: 'pointer' }} onClick={() => cmd.win('midi')}
      onMouseEnter={() => hint(`MIDI: ${status === 'ready' ? 'listo' : status}${learn ? ' · Learn activo' : ''} · clic: configuración MIDI`)}>
      <div ref={ref} style={{ width: 9, height: 9, borderRadius: '50%', background: learn ? '#f2994a' : '#3b4a2c', border: '1px solid #111' }} />
      <span style={{ fontSize: 8.5, color: '#8d979f', fontWeight: 700 }}>MIDI</span>
    </div>
  );
}

function WinBtn({ id, icon, title }: { id: string; icon: React.ReactElement; title: string }) {
  const open = useStore((s) => (id === 'browser' ? s.browserOpen : s.windows[id]?.open));
  return <button className={`tbtn winbtn ${open ? 'open' : ''}`} title={title} onMouseEnter={() => hint(title)} onClick={() => (id === 'browser' ? cmd.toggleBrowser() : cmd.win(id))}>{icon}</button>;
}

export function TopBar() {
  const playState = useStore((x) => x.playState);
  const mode = useStore((x) => x.mode);
  const recording = useStore((x) => x.recording);
  const metronome = useStore((x) => x.metronome);
  const hintText = useStore((x) => (x.prefs.showHints ? x.hint : ''));
  const typing = useStore((x) => x.typingKeyboard);
  const name = useStore((x) => x.project.name);
  const dirty = useStore((x) => x.dirty);
  const masterVol = useStore((x) => x.project.masterVol);
  const timeSig = useStore((x) => x.project.timeSig);
  const patterns = useStore((x) => x.project.patterns);
  const curPat = useStore((x) => x.project.currentPattern);
  const plSnap = useStore((x) => x.plSnap);
  const pat = currentPattern();
  return (
    <div className="topbar">
      <div className="tb-group tb-col" style={{ alignItems: 'flex-start' }}>
        <MenuBar />
        <div className="hintbar">{hintText || 'Listo'}</div>
      </div>
      <div className="tb-group tb-col" style={{ alignItems: 'flex-start', minWidth: 120 }}>
        <span className="title-proj" onDoubleClick={cmd.renameProject} title="Doble clic para renombrar">{name}{dirty ? ' *' : ''}</span>
        <div style={{ display: 'flex', gap: 3 }}>
          <button className="tbtn" title="Deshacer (Ctrl+Z)" onClick={cmd.undo}>{Icon.undo}</button>
          <button className="tbtn" title="Rehacer (Ctrl+Y)" onClick={cmd.redo}>{Icon.redo}</button>
          <button className="tbtn" title="Guardar (Ctrl+S)" onClick={cmd.save}>{Icon.save}</button>
          <button className="tbtn" title="Exportar WAV (Ctrl+R)" onClick={cmd.exportWav}>{Icon.export}</button>
        </div>
      </div>
      <div className="tb-group">
        <div className="modeswitch" onClick={cmd.toggleMode} onMouseEnter={() => hint('Modo de reproducción: PAT (patrón en bucle) / SONG (playlist) · tecla L')} style={{ cursor: 'pointer' }}>
          <div className={`opt ${mode === 'pattern' ? 'on' : ''}`}><span className="dot" />PAT</div>
          <div className={`opt ${mode === 'song' ? 'on' : ''}`}><span className="dot" />SONG</div>
        </div>
        <button className={`tbtn big green ${playState === 'playing' ? 'on' : ''}`} title="Reproducir / Pausa (Ctrl+Espacio) · Espacio: reproducir / detener" onClick={cmd.playPause}>{playState === 'playing' ? Icon.pause : Icon.play}</button>
        <button className="tbtn big" title="Detener y volver al inicio (Espacio mientras suena / tecla Fin)" onClick={cmd.stop}>{Icon.stop}</button>
        <button className={`tbtn big red ${recording ? 'on' : ''}`} title="Armar grabación de notas (R) · clic der.: grabar audio" onClick={cmd.record} onContextMenu={(e) => { e.preventDefault(); cmd.win('recorder'); }}>{Icon.rec}</button>
        <button className="tbtn" title="Grabación de audio (micrófono / entrada de línea)" onClick={() => cmd.win('recorder')} style={{ fontSize: 9, height: 30 }}>AUDIO<br />REC</button>
      </div>
      <div className="tb-group">
        <TempoLCD />
        <TimeLCD />
      </div>
      <div className="tb-group tb-col">
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <button className={`tbtn ${metronome ? 'on' : ''}`} title="Metrónomo (Ctrl+M)" onClick={cmd.metronome}>{Icon.metro}</button>
          <button className={`tbtn ${typing ? 'on' : ''}`} title="Teclado del PC como piano (Z-M / Q-U, +/- octava)" onClick={() => { setState({ typingKeyboard: !typing }); hint(!typing ? 'Teclado como piano activado: Z S X D C… y Q 2 W 3 E… tocan el canal seleccionado' : 'Teclado como piano desactivado'); }}>{Icon.piano}</button>
          <select className="sel" value={`${timeSig[0]}/${timeSig[1]}`} title="Compás" onMouseEnter={() => hint('Compás del proyecto')}
            onChange={(e) => { const [a, b] = e.target.value.split('/').map(Number); mutate('Compás', (d) => { d.timeSig = [a, b]; }); }}>
            {['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8'].map((x) => <option key={x}>{x}</option>)}
          </select>
        </div>
        <select className="sel" value={plSnap} title="Ajuste (snap) del Playlist" onMouseEnter={() => hint('Snap global del Playlist')} onChange={(e) => setState({ plSnap: e.target.value })}>
          {SNAP_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
      </div>
      <div className="tb-group tb-col">
        <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
          <span style={{ width: 8, height: 14, borderRadius: 2, background: pat.color }} onContextMenu={(e) => { e.preventDefault(); showMenu(e, cmd.patternMenu(curPat)); }} />
          <select className="sel" style={{ width: 110 }} value={curPat} title="Patrón actual (clic derecho: renombrar, clonar, eliminar)" onMouseEnter={() => hint('Patrón actual (teclado numérico +/-) · clic derecho: menú del patrón')} onChange={(e) => selectPattern(e.target.value)}
            onContextMenu={(e) => { e.preventDefault(); showMenu(e, cmd.patternMenu(curPat)); }}>
            {patterns.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="tbtn" title="Nuevo patrón (F4)" onClick={() => cmd.addPattern()}>{Icon.plus}</button>
        </div>
        <div style={{ display: 'flex', gap: 3 }}>
          <button className="tbtn" style={{ fontSize: 9.5 }} title="Clonar patrón" onClick={() => cmd.clonePattern()}>Clonar</button>
          <button className="tbtn" style={{ fontSize: 9.5 }} title="Renombrar patrón (F2)" onClick={() => cmd.renamePattern()}>Nombre</button>
          <button className="tbtn" style={{ fontSize: 9.5 }} title="Eliminar el patrón actual (y sus clips del Playlist; Ctrl+Z lo deshace)" disabled={patterns.length <= 1} onClick={() => void cmd.deletePattern()}>Borrar</button>
        </div>
      </div>
      <div className="tb-group">
        <Knob name="Volumen master" label="MASTER" value={masterVol} min={0} max={1.25} def={0.8} fmt={fmtDb} automation="master.vol"
          onChange={(v) => mutateSilent((d) => { d.masterVol = v; })} size={30} />
        <Scope />
        <MidiLed />
        <ChordReadout />
      </div>
      <div className="tb-group" style={{ gap: 3 }}>
        <WinBtn id="playlist" icon={Icon.playlist} title="Playlist (F5)" />
        <WinBtn id="channelRack" icon={Icon.rack} title="Channel Rack (F6)" />
        <WinBtn id="pianoRoll" icon={Icon.piano} title="Piano Roll (F7)" />
        <WinBtn id="browser" icon={Icon.browser} title="Browser (Alt+F8)" />
        <WinBtn id="mixer" icon={Icon.mixer} title="Mixer (F9)" />
      </div>
    </div>
  );
}
