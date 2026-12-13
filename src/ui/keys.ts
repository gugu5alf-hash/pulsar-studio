// Atajos de teclado globales y teclado del PC como piano.
import { getState, setState, hint } from '../state/store';
import { cmd } from './commands';
import { engine } from '../audio/engine';
import { prCmd } from './windows/PianoRoll';
import { deleteSelectedClips, duplicateSelectedClips } from './windows/Playlist';
import { stepPattern, deleteChannels, cloneChannel } from '../state/actions';
import type { Tool } from '../state/store';
import { liveNoteOn, liveNoteOff, useLive, setLiveOctave } from '../audio/live';

const PIANO: Record<string, number> = {
  KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11, Comma: 12, KeyL: 13, Period: 14,
  KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17, Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23, KeyI: 24, Digit9: 25, KeyO: 26, Digit0: 27, KeyP: 28,
};
// la octava es la misma que la del teclado en pantalla (audio/live.ts); C5 = 60
const held = new Map<string, number>(); // código de tecla -> nota
/** Nota que toca una tecla del PC con la octava actual (para las etiquetas del teclado en pantalla). */
export function qwertyKeyFor(code: string): number | null { return code in PIANO ? useLive.getState().octave * 12 + PIANO[code] : null; }
export const QWERTY_CODES = PIANO;

function focusedWindow(): string | null {
  const w = getState().windows;
  let best: string | null = null, z = -1;
  for (const [k, v] of Object.entries(w)) if (v.open && v.z > z) { z = v.z; best = k; }
  return best;
}

const TOOL_KEYS: Record<string, Tool> = { KeyP: 'draw', KeyB: 'paint', KeyE: 'select', KeyC: 'slice', KeyD: 'erase', KeyT: 'mute' };

export function installKeyboard() {
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const s = getState();
    const ctrl = e.ctrlKey || e.metaKey;
    const win = focusedWindow();

    // ---- teclado como piano ----
    if (s.typingKeyboard && !ctrl && !e.altKey && e.code in PIANO) {
      e.preventDefault();
      if (e.repeat || held.has(e.code)) return;
      const key = useLive.getState().octave * 12 + PIANO[e.code];
      held.set(e.code, key);
      liveNoteOn('qwerty', key);
      return;
    }
    if (s.typingKeyboard && !ctrl && (e.key === '+' || e.key === '-') && e.code !== 'NumpadAdd' && e.code !== 'NumpadSubtract') {
      const o = Math.max(1, Math.min(9, useLive.getState().octave + (e.key === '+' ? 1 : -1))); setLiveOctave(o); hint(`Octava del teclado: C${o}`); return;
    }

    const k = e.code;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'Space') { handled(); if (ctrl) cmd.playPause(); else cmd.playStop(); return; }
    if (k === 'End') { handled(); cmd.stop(); return; }
    if (k === 'F1') { handled(); cmd.win('shortcuts'); return; }
    if (k === 'F2') { handled(); if (win === 'channelRack' && s.selectedChannel) import('../state/actions').then((m) => m.renameChannel(s.selectedChannel!)); else cmd.renamePattern(); return; }
    if (k === 'F4') { handled(); cmd.addPattern(); return; }
    if (k === 'F5') { handled(); cmd.win('playlist'); return; }
    if (k === 'F6') { handled(); cmd.win('channelRack'); return; }
    if (k === 'F7') { handled(); cmd.win('pianoRoll'); return; }
    if (k === 'F8' && e.altKey) { handled(); cmd.toggleBrowser(); return; }
    if (k === 'F9') { handled(); cmd.win('mixer'); return; }
    if (k === 'KeyK' && e.altKey && !ctrl) { handled(); cmd.win('keyboard'); return; }
    if (k === 'F10') { handled(); cmd.win('prefs'); return; }
    if (k === 'NumpadAdd') { handled(); stepPattern(1); return; }
    if (k === 'NumpadSubtract') { handled(); stepPattern(-1); return; }

    if (ctrl) {
      switch (k) {
        case 'KeyZ': handled(); if (e.shiftKey) cmd.redo(); else cmd.undo(); return;
        case 'KeyY': handled(); cmd.redo(); return;
        case 'KeyS': handled(); if (e.shiftKey) cmd.saveAs(); else cmd.save(); return;
        case 'KeyO': handled(); cmd.open(); return;
        case 'KeyN': handled(); cmd.newProject(); return;
        case 'KeyR': handled(); cmd.exportWav(); return;
        case 'KeyI': handled(); cmd.importAudio(); return;
        case 'KeyM': handled(); cmd.metronome(); return;
        case 'KeyA': if (win === 'pianoRoll') { handled(); prCmd.selectAll(); } else if (win === 'playlist') { handled(); setState({ selClips: s.project.clips.map((c) => c.id) }); } return;
        case 'KeyC': if (win === 'pianoRoll') { handled(); prCmd.copy(); } else if (e.shiftKey) { handled(); cmd.clonePattern(); } return;
        case 'KeyX': if (win === 'pianoRoll') { handled(); prCmd.cut(); } return;
        case 'KeyV': if (win === 'pianoRoll') { handled(); prCmd.paste(); } return;
        case 'KeyB': handled(); if (win === 'playlist') duplicateSelectedClips(); else prCmd.duplicate(); return;
        case 'KeyQ': handled(); prCmd.quantize(false); return;
        case 'ArrowUp': if (win === 'pianoRoll') { handled(); prCmd.transpose(12); } return;
        case 'ArrowDown': if (win === 'pianoRoll') { handled(); prCmd.transpose(-12); } return;
      }
      return;
    }
    if (e.altKey) {
      if (k === 'KeyC' && s.selectedChannel) { handled(); cloneChannel(s.selectedChannel); }
      if (k === 'Delete' && s.selectedChannel) { handled(); deleteChannels(s.selectedChannels.length ? s.selectedChannels : [s.selectedChannel]); }
      return;
    }
    if (k === 'Delete' || k === 'Backspace') {
      if (win === 'pianoRoll' && s.selNotes.length) { handled(); prCmd.delete(); }
      else if (win === 'playlist' && s.selClips.length) { handled(); deleteSelectedClips(); }
      return;
    }
    if (k === 'Escape') { setState({ selNotes: [], selClips: [] }); return; }
    if (win === 'pianoRoll') {
      if (k === 'ArrowUp') { handled(); prCmd.transpose(e.shiftKey ? 12 : 1); return; }
      if (k === 'ArrowDown') { handled(); prCmd.transpose(e.shiftKey ? -12 : -1); return; }
      if (k === 'ArrowLeft') { handled(); prCmd.nudge(-1); return; }
      if (k === 'ArrowRight') { handled(); prCmd.nudge(1); return; }
    }
    if (k in TOOL_KEYS && (win === 'pianoRoll' || win === 'playlist')) {
      handled();
      const tool = TOOL_KEYS[k];
      if (win === 'pianoRoll') { if (tool !== 'mute') setState({ prTool: tool }); } else setState({ plTool: tool });
      hint(`Herramienta: ${tool}`);
      return;
    }
    if (k === 'KeyL') { handled(); cmd.toggleMode(); return; }
    if (k === 'KeyR') { handled(); cmd.record(); return; }
  }, true);

  window.addEventListener('keyup', (e) => {
    const k = held.get(e.code);
    if (k !== undefined) { held.delete(e.code); liveNoteOff('qwerty', k); }
  });
  window.addEventListener('blur', () => { held.forEach((k) => liveNoteOff('qwerty', k)); held.clear(); });
}
