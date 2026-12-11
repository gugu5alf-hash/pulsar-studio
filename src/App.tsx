import { useEffect, useState } from 'react';
import { useStore, setState, getState } from './state/store';
import { TopBar } from './ui/TopBar';
import { Browser } from './ui/Browser';
import { ChannelRack } from './ui/windows/ChannelRack';
import { Playlist } from './ui/windows/Playlist';
import { PianoRoll } from './ui/windows/PianoRoll';
import { Mixer } from './ui/windows/Mixer';
import { ChannelWindow, FxWindow, AutomationWindow } from './ui/windows/Plugins';
import { ExportWindow, PrefsWindow, HistoryWindow, ShortcutsWindow } from './ui/windows/Auxiliares';
import { MidiWindow } from './ui/windows/MidiWindow';
import { PianoKeyboard } from './ui/windows/PianoKeyboard';
import { RecorderWindow } from './ui/windows/RecorderWindow';
import { ClipPropsWindow } from './ui/windows/ClipProps';
import { NativeBrowserWindow, NativePluginWindow } from './ui/windows/NativePlugins';
import { ContextMenuHost, PromptHost, ToastHost } from './ui/components/Overlays';
import { startDrag } from './ui/components/Controls';
import { Sf2Dialog } from './ui/instrumentsUi';

function Workspace() {
  const plugins = useStore((s) => s.pluginWindows);
  return (
    <div className="workspace" onContextMenu={(e) => e.preventDefault()}>
      <div className="wmark">PULSAR</div>
      <Playlist />
      <ChannelRack />
      <PianoRoll />
      <Mixer />
      {plugins.map((k) => k.startsWith('ch:') ? <ChannelWindow key={k} id={k} /> : k.startsWith('fx:') ? <FxWindow key={k} id={k} /> : k.startsWith('nplug:') ? <NativePluginWindow key={k} id={k} /> : <AutomationWindow key={k} id={k} />)}
      <HistoryWindow />
      <PrefsWindow />
      <ShortcutsWindow />
      <ExportWindow />
      <MidiWindow />
      <PianoKeyboard />
      <RecorderWindow />
      <ClipPropsWindow />
      <NativeBrowserWindow />
    </div>
  );
}

function StatusBar() {
  const ch = useStore((s) => s.project.channels.length);
  const pats = useStore((s) => s.project.patterns.length);
  const clips = useStore((s) => s.project.clips.length);
  const mode = useStore((s) => s.mode);
  const rec = useStore((s) => s.recording);
  const typing = useStore((s) => s.typingKeyboard);
  const [sr, setSr] = useState('');
  useEffect(() => { const t = setInterval(() => { const c = (window as any).__pulsarCtx as AudioContext | undefined; if (c) setSr(`${c.sampleRate} Hz · latencia ${Math.round(((c.baseLatency || 0) + ((c as any).outputLatency || 0)) * 1000)} ms · ${c.state}`); }, 1000); return () => clearInterval(t); }, []);
  return (
    <div className="statusbar">
      <span>{ch} canales · {pats} patrones · {clips} clips</span>
      <span>Modo: {mode === 'pattern' ? 'Patrón' : 'Canción'}</span>
      {rec && <span style={{ color: '#ff7a6f' }}>● Grabación armada</span>}
      {typing && <span style={{ color: '#ffbb6e' }}>⌨ Teclado como piano</span>}
      <span style={{ flex: 1 }} />
      <span>{sr || 'Audio: inactivo (pulsa Play o toca una nota)'}</span>
    </div>
  );
}

export default function App() {
  const browserOpen = useStore((s) => s.browserOpen);
  const scale = useStore((s) => s.prefs.uiScale);
  return (
    <div className="app" style={{ zoom: scale } as any}>
      <TopBar />
      <div className="main">
        {browserOpen && <Browser />}
        {browserOpen && <div className="splitter" onPointerDown={(e) => { const w = getState().browserWidth; startDrag(e, (dx) => setState({ browserWidth: Math.max(160, Math.min(520, w + dx)) })); }} />}
        <Workspace />
      </div>
      <StatusBar />
      <ContextMenuHost />
      <PromptHost />
      <Sf2Dialog />
      <ToastHost />
    </div>
  );
}
