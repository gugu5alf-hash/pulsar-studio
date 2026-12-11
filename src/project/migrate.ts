// Migraciones del modelo de proyecto: cualquier archivo antiguo se actualiza al abrirlo.
import { PROJECT_VERSION, type Project } from '../state/types';

export function migrate(raw: any): Project {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.channels)) throw new Error('Archivo de proyecto no válido');
  const v = typeof raw.version === 'number' ? raw.version : 1;
  if (v > PROJECT_VERSION) throw new Error(`Este proyecto se creó con una versión más reciente de Pulsar Studio (formato v${v})`);
  const p = raw as Project;
  // v1 -> v2: MIDI, mapa de tempo, cambios de compás, plugins nativos
  if (v < 2) {
    p.midiMap = [];
    p.tempo = [];
    p.sigs = [];
    p.plugins = [];
  }
  // campos que pudieron faltar en archivos v1 tempranos
  p.tracks.forEach((t) => { if (t.mixer == null) t.mixer = 0; });
  p.markers ??= []; p.automations ??= []; p.loop ??= { enabled: false, start: 0, end: 96 * 16 };
  p.midiMap ??= []; p.tempo ??= []; p.sigs ??= []; p.plugins ??= [];
  p.version = PROJECT_VERSION;
  return p;
}
