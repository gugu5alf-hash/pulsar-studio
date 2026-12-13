// Comandos globales: los usan el menú principal y los atajos de teclado.
import { engine } from '../audio/engine';
import { getState, openWindow, redo, setState, undo, mutate, toast, hint, defaultWindows } from '../state/store';
import { newProjectAction, openProjectDialog, saveProject, importAudioFiles, pickFile, saveToLibrary } from '../project/io';
import { askConfirm, askText, type MenuItem } from './dialog';
import { addChannel, addMixerTrack, addPattern, clonePattern, deletePattern as deletePatternNow, renamePattern, selectPattern, toggleMode } from '../state/actions';

export const cmd = {
  async newProject() {
    if (getState().dirty && !(await askConfirm('Proyecto nuevo', 'Hay cambios sin guardar. ¿Descartarlos y crear un proyecto nuevo?'))) return;
    engine.stop();
    newProjectAction();
  },
  async open() {
    if (getState().dirty && !(await askConfirm('Abrir proyecto', 'Hay cambios sin guardar. ¿Descartarlos?'))) return;
    engine.stop();
    await openProjectDialog();
  },
  save: () => saveProject(false),
  saveAs: () => saveProject(true),
  async saveLibrary() {
    const p = getState().project;
    const name = await askText('Guardar en la biblioteca (carpeta Projects del Browser)', p.name);
    if (!name) return;
    mutate('Renombrar proyecto', (d) => { d.name = name; });
    await saveToLibrary(getState().project);
    setState({ dirty: false });
    toast(`Guardado en la biblioteca: ${name}`);
  },
  async renameProject() {
    const name = await askText('Nombre del proyecto', getState().project.name);
    if (name) mutate('Renombrar proyecto', (d) => { d.name = name; });
  },
  exportWav: () => openWindow('export'),
  async importAudio() {
    const files = await pickFile('audio/*,.wav,.mp3,.ogg,.flac,.aif,.aiff,.m4a', true);
    if (files.length) await importAudioFiles(files);
  },
  undo, redo,
  playPause() { engine.togglePlay(); },
  /** Espacio, como en FL Studio: reproduce o detiene (y vuelve al inicio). Ctrl+Espacio pausa. */
  playStop() { if (engine.playing) engine.stop(); else engine.play(); },
  stop() { engine.stop(); },
  record() {
    const on = !getState().recording;
    setState({ recording: on });
    hint(on ? 'Grabación armada: toca con el teclado del PC (Z-M, Q-U) o el piano mientras reproduce' : 'Grabación desactivada');
  },
  metronome() { setState({ metronome: !getState().metronome }); },
  toggleMode,
  addSampler: () => addChannel('sampler'),
  addSynth: () => addChannel('synth'),
  addPattern, clonePattern, renamePattern,
  /** Elimina un patrón (por defecto el actual). Si tiene clips en el Playlist, pide confirmación (se puede deshacer). */
  async deletePattern(id = getState().project.currentPattern) {
    const p = getState().project;
    const pat = p.patterns.find((x) => x.id === id); if (!pat) return;
    if (p.patterns.length <= 1) { toast('El proyecto necesita al menos un patrón'); return; }
    const n = p.clips.filter((c) => c.patternId === id).length;
    if (n && !(await askConfirm('Eliminar patrón', `«${pat.name}» tiene ${n} clip${n > 1 ? 's' : ''} en el Playlist que también se borrarán. ¿Eliminarlo? (Ctrl+Z lo deshace)`))) return;
    deletePatternNow(id);
    hint(`Patrón «${pat.name}» eliminado · Ctrl+Z para deshacer`);
  },
  /** Menú contextual de un patrón (selector de patrones, lista PATTERNS del Playlist). */
  patternMenu(id: string): MenuItem[] {
    const p = getState().project;
    const pat = p.patterns.find((x) => x.id === id); if (!pat) return [];
    return [
      { label: pat.name, disabled: true, color: pat.color }, { separator: true },
      { label: 'Abrir en Channel Rack', action: () => { selectPattern(id); openWindow('channelRack', true); } },
      { label: 'Renombrar…', shortcut: 'F2', action: () => renamePattern(id) },
      { label: 'Clonar', shortcut: 'Shift+Ctrl+C', action: () => clonePattern(id) },
      { label: 'Nuevo patrón', shortcut: 'F4', action: () => addPattern() },
      { separator: true },
      { label: 'Eliminar patrón', disabled: p.patterns.length <= 1, action: () => cmd.deletePattern(id) },
    ];
  },
  addMixerTrack,
  win: (id: string) => openWindow(id, true),
  resetLayout() { setState({ windows: { ...getState().windows, ...defaultWindows() } }); },
  toggleBrowser() { setState({ browserOpen: !getState().browserOpen }); },
  tempo(delta: number) { mutate('Tempo', (d) => { d.bpm = Math.max(20, Math.min(400, Math.round((d.bpm + delta) * 100) / 100)); }); },
};
