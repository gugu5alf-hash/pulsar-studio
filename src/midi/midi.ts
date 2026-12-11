// Entrada MIDI de hardware (Web MIDI API; en Electron, Chromium usa los backends nativos
// del sistema: CoreMIDI en macOS, WinMM/WinRT en Windows, ALSA en Linux).
// - Note On / Note Off con velocidad -> instrumento del canal seleccionado en tiempo real
// - Grabación en el Piano Roll (con la grabación armada y el transporte en marcha)
// - Control Change -> parámetros asignados con MIDI Learn (guardados en el proyecto)
// - Pedal de sustain (CC64)
import { create } from 'zustand';
import { getState, mutateSilent, hint, toast, mutate } from '../state/store';
import { engine } from '../audio/engine';
import { resolveTarget, valOf } from '../audio/params';
import { bendFrom14 } from '../audio/graph';
import { liveNoteOn, liveNoteOff, setLiveSustain, livePitchBend } from '../audio/live';

export interface MidiDevice { id: string; name: string; manufacturer: string; state: string }

interface MidiState {
  supported: boolean;
  status: 'idle' | 'requesting' | 'ready' | 'denied' | 'unsupported';
  error: string;
  inputs: MidiDevice[];
  enabled: string[]; // nombres de dispositivos habilitados ('*' = todos)
  channel: number; // 0 = omni, 1..16
  learn: { target: string; label: string } | null;
  activity: number; // contador para el LED de actividad
  last: string; // último evento recibido (texto)
}

const PREF_KEY = 'pulsar.midi.v1';
function loadPrefs(): { enabled: string[]; channel: number } {
  try { const s = localStorage.getItem(PREF_KEY); if (s) return { enabled: ['*'], channel: 0, ...JSON.parse(s) }; } catch { /* */ }
  return { enabled: ['*'], channel: 0 };
}
const prefs0 = loadPrefs();

export const useMidi = create<MidiState>(() => ({
  supported: typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator,
  status: 'idle', error: '', inputs: [], enabled: prefs0.enabled, channel: prefs0.channel, learn: null, activity: 0, last: '',
}));
useMidi.subscribe((s, p) => {
  if (s.enabled !== p.enabled || s.channel !== p.channel) {
    try { localStorage.setItem(PREF_KEY, JSON.stringify({ enabled: s.enabled, channel: s.channel })); } catch { /* */ }
  }
});

let access: MIDIAccess | null = null;

function refreshInputs() {
  if (!access) return;
  const inputs: MidiDevice[] = [];
  access.inputs.forEach((i) => {
    inputs.push({ id: i.id, name: i.name ?? 'MIDI', manufacturer: i.manufacturer ?? '', state: i.state });
    i.onmidimessage = (e) => onMessage(i, e as MIDIMessageEvent);
  });
  useMidi.setState({ inputs });
}

export async function initMidi(): Promise<void> {
  const st = useMidi.getState();
  if (!st.supported) { useMidi.setState({ status: 'unsupported' }); return; }
  if (access || st.status === 'requesting') { refreshInputs(); return; }
  useMidi.setState({ status: 'requesting' });
  try {
    access = await navigator.requestMIDIAccess({ sysex: false });
    access.onstatechange = (e) => {
      refreshInputs();
      const port = (e as MIDIConnectionEvent).port;
      if (port && port.type === 'input') hint(`MIDI: ${port.name} ${port.state === 'connected' ? 'conectado' : 'desconectado'}`);
    };
    useMidi.setState({ status: 'ready', error: '' });
    refreshInputs();
  } catch (e: any) {
    useMidi.setState({ status: 'denied', error: String(e?.message ?? e) });
  }
}

export function isInputEnabled(name: string) {
  const en = useMidi.getState().enabled;
  return en.includes('*') || en.includes(name);
}
export function setInputEnabled(name: string, on: boolean) {
  let en = useMidi.getState().enabled.filter((x) => x !== '*');
  if (on) en = [...new Set([...en, name])]; else en = en.filter((x) => x !== name);
  useMidi.setState({ enabled: en });
}
export function enableAllInputs() { useMidi.setState({ enabled: ['*'] }); }

export function startLearn(target: string, label: string) {
  void initMidi();
  useMidi.setState({ learn: { target, label } });
  hint(`MIDI Learn: mueve un control de tu dispositivo para asignarlo a «${label}»`);
}
export function cancelLearn() { useMidi.setState({ learn: null }); }

export function removeMapping(target: string) {
  mutate('Quitar asignación MIDI', (d) => { d.midiMap = d.midiMap.filter((m) => m.target !== target); });
}
export function mappingFor(target: string) {
  return getState().project.midiMap.find((m) => m.target === target);
}

// Las notas, el sustain y el pitch bend pasan por audio/live.ts: el mismo instrumento que el teclado del PC y el
// teclado en pantalla (el canal del teclado).
export function midiNoteOn(key: number, vel: number) { liveNoteOn('midi', key, vel); }
export function midiNoteOff(key: number) { liveNoteOff('midi', key); }
function setSustain(on: boolean) { setLiveSustain(on); }

function applyCC(cc: number, chan: number, value: number) {
  const st = useMidi.getState();
  if (st.learn) {
    const { target, label } = st.learn;
    mutate(`MIDI Learn: ${label}`, (d) => {
      d.midiMap = d.midiMap.filter((m) => m.target !== target && !(m.cc === cc && (m.channel === chan || m.channel === -1)));
      d.midiMap.push({ cc, channel: chan, target });
    });
    useMidi.setState({ learn: null });
    toast(`CC ${cc} (canal ${chan + 1}) → ${label}`);
    return;
  }
  if (cc === 64) { setSustain(value >= 64); return; }
  const p = getState().project;
  for (const m of p.midiMap) {
    if (m.cc !== cc || (m.channel !== -1 && m.channel !== chan)) continue;
    const info = resolveTarget(p, m.target);
    if (!info) continue;
    const v = valOf(info.spec, value / 127);
    mutateSilent((d) => info.set(d, v));
    hint(`${info.label}: ${v.toFixed(2)} (CC ${cc})`);
  }
}

function onMessage(input: MIDIInput, e: MIDIMessageEvent) {
  const data = e.data;
  if (!data || data.length < 1) return;
  if (!isInputEnabled(input.name ?? '')) return;
  const status = data[0] & 0xf0;
  const chan = data[0] & 0x0f;
  if (status >= 0xf0) return; // reloj, sysex, etc.
  const want = useMidi.getState().channel;
  if (want !== 0 && chan !== want - 1) return;
  const d1 = data[1] ?? 0, d2 = data[2] ?? 0;
  let text = '';
  if (status === 0x90 && d2 > 0) { midiNoteOn(d1, d2 / 127); text = `Note On ${d1} vel ${d2}`; }
  else if (status === 0x80 || (status === 0x90 && d2 === 0)) { midiNoteOff(d1); text = `Note Off ${d1}`; }
  else if (status === 0xb0) { applyCC(d1, chan, d2); text = `CC ${d1} = ${d2}`; }
  else if (status === 0xe0) { const v = (d2 << 7) | d1; applyBend(bendFrom14(v)); text = `Pitch bend ${v - 8192}`; }
  else return;
  useMidi.setState((s) => ({ activity: s.activity + 1, last: `${input.name} · ch ${chan + 1} · ${text}` }));
}

/** Rueda de pitch bend (-1..1) sobre el canal que toca el teclado (instrumentos propios y plugins). */
export function applyBend(norm: number) { livePitchBend(norm); }

/** Para pruebas y para el host nativo: inyectar un mensaje MIDI como si viniera de hardware. */
export function injectMidi(bytes: number[], deviceName = 'Virtual') {
  onMessage({ name: deviceName } as MIDIInput, { data: new Uint8Array(bytes) } as MIDIMessageEvent);
}
