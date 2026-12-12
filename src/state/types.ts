// Modelo de datos del proyecto. Todo es serializable (JSON) para guardar/abrir
// y para el historial de deshacer/rehacer. Los buffers de audio NO viven aquí:
// se guardan en el registro de samples (audio/samples.ts) por id.

export const PPQ = 96; // ticks por negra
export const STEP_TICKS = PPQ / 4; // una semicorchea = un "step"

export type Id = string;

export interface SynthOsc {
  wave: OscillatorType; // sine | square | sawtooth | triangle
  coarse: number; // semitonos -24..24
  fine: number; // cents -100..100
  level: number; // 0..1
}

export interface SynthParams {
  osc: [SynthOsc, SynthOsc, SynthOsc];
  attack: number; decay: number; sustain: number; release: number; // s, s, 0..1, s
  cutoff: number; // Hz
  resonance: number; // Q
  filterEnv: number; // 0..1 cantidad de envolvente de filtro
  glide: number; // s (portamento monofónico desactivado si 0)
}

export interface SamplerParams {
  root: number; // nota MIDI de la muestra (60 = C5)
  attack: number; release: number; // s
  reverse: boolean;
  startOffset: number; // 0..1 del sample
  pitch: number; // semitonos fino -12..12
  cut: boolean; // una voz a la vez (cortar la anterior)
}

export type ChannelKind = 'sampler' | 'synth' | 'plugin' | 'multi'; // plugin = instrumento nativo (VST3/AU, sólo escritorio); multi = instrumento multisample de biblioteca

export interface Channel {
  id: Id;
  name: string;
  kind: ChannelKind;
  color: string;
  vol: number; // 0..1.25
  pan: number; // -1..1
  mute: boolean;
  mixerTrack: number; // índice de pista del mixer (0 = master)
  sampleId?: Id; // para sampler
  pluginRef?: Id; // para kind 'plugin': id de Project.plugins
  bend?: number; // pitch bend del canal (-1..1, automatizable); la rueda MIDI lo mueve en vivo
  bendRange?: number; // rango del pitch bend en semitonos (por defecto 2). Los plugins usan su propio rango
  instrumentId?: string; // kind 'multi': "lib:<id>" (biblioteca incluida) o "user:<id>" (importado)
  instrumentName?: string; // nombre del instrumento (para avisar si falta en otro equipo)
  sampler: SamplerParams;
  synth: SynthParams;
}

export interface Step { on: boolean; vel: number } // vel 0..1

export interface Note {
  id: Id;
  key: number; // MIDI 0..127
  start: number; // ticks
  len: number; // ticks
  vel: number; // 0..1
}

export interface Pattern {
  id: Id;
  name: string;
  color: string;
  length: number; // en steps
  steps: Record<Id, Step[]>; // por canal
  notes: Record<Id, Note[]>; // por canal (piano roll)
  /** Pitch bend del patrón por canal (carril del Piano Roll): puntos {t: tick, v: -1..1}, lineal entre puntos.
   *  Solo suena mientras se reproduce este patrón; al terminar, el canal vuelve a su bend propio. */
  bend?: Record<Id, BendPoint[]>;
}
export interface BendPoint { t: number; v: number }

export type ClipKind = 'pattern' | 'audio' | 'automation';

export interface AutoPoint { t: number; v: number } // t en ticks relativo al clip, v normalizado 0..1

export interface Clip {
  id: Id;
  kind: ClipKind;
  track: number; // índice de pista del playlist
  start: number; // ticks
  length: number; // ticks
  offset: number; // ticks dentro del contenido (para recortar por la izquierda)
  patternId?: Id;
  sampleId?: Id;
  autoId?: Id;
  muted?: boolean;
  stretch?: ClipStretch; // sólo clips de audio
  recorded?: boolean; // creado por la grabación de audio
}

/** Edición temporal de un clip de audio.
 *  resample: cambia la velocidad de reproducción (tono y duración cambian juntos, como un tocadiscos).
 *  stretch: time-stretch con conservación del tono (phase vocoder) + pitch independiente. */
export interface ClipStretch {
  mode: 'resample' | 'stretch';
  ratio: number; // duración resultante / duración original (2 = el doble de largo)
  pitch: number; // semitonos (sólo en modo stretch; en resample el tono lo marca la velocidad)
  sampleBpm?: number; // tempo original del sample: si está, el clip sigue al tempo del proyecto (ratio = sampleBpm / tempo en el inicio del clip)
}

export interface MidiMapping { cc: number; channel: number; target: string } // channel -1 = omni

/** Punto del mapa de tempo. ramp=true: transición gradual desde el punto anterior; false: cambio instantáneo. */
export interface TempoPoint { id: Id; tick: number; bpm: number; ramp: boolean }

/** Cambio de compás al inicio del compás `bar` (0 = primer compás). */
export interface SigChange { id: Id; bar: number; num: number; den: number }

export interface AutomationLane {
  id: Id;
  name: string;
  target: string; // ver audio/params.ts
  points: AutoPoint[];
  color: string;
}

export interface PlaylistTrack { name: string; mute: boolean; color: string; height: number; mixer: number } // mixer: pista del mixer para clips de audio

export interface Marker { id: Id; tick: number; name: string }

export type FxType = 'eq' | 'reverb' | 'delay' | 'compressor' | 'distortion' | 'filter' | 'plugin';

export interface FxSlot {
  id: Id;
  type: FxType;
  enabled: boolean;
  mix: number; // 0..1
  params: Record<string, number>;
  pluginRef?: Id; // type 'plugin': id de Project.plugins (efecto nativo)
}

export interface MixerTrack {
  id: number; // 0 = master
  name: string;
  color: string;
  vol: number; // 0..1.25 (fader)
  pan: number;
  gain: number; // ganancia de entrada 0..2
  mute: boolean;
  solo: boolean;
  routes: number[]; // pistas destino
  fx: (FxSlot | null)[]; // 8 slots
}

export interface SampleRef {
  id: Id;
  name: string;
  source: 'builtin' | 'user';
  key?: string; // clave del sample incorporado
  data?: string; // base64 del archivo original (sólo al serializar a archivo)
  mime?: string;
}

export const PROJECT_VERSION = 2;

export interface Project {
  version: number;
  name: string;
  bpm: number;
  timeSig: [number, number];
  swing: number; // 0..1
  masterVol: number;
  channels: Channel[];
  patterns: Pattern[];
  currentPattern: Id;
  tracks: PlaylistTrack[];
  clips: Clip[];
  automations: AutomationLane[];
  markers: Marker[];
  mixer: MixerTrack[];
  samples: SampleRef[];
  loop: { enabled: boolean; start: number; end: number };
  // v2
  midiMap: MidiMapping[];
  tempo: TempoPoint[]; // cambios de tempo después del inicio (el tempo inicial es `bpm`)
  sigs: SigChange[]; // cambios de compás después del inicio (el compás inicial es `timeSig`)
  plugins: PluginInstance[]; // instancias de plugins nativos (VST3/AU) – sólo escritorio
}

export interface PluginInstance {
  id: Id;
  pluginId: string; // identificador del plugin en el host nativo (formato + ruta + uid)
  name: string;
  format: 'VST3' | 'AudioUnit' | string;
  kind: 'instrument' | 'effect';
  state?: string; // estado binario del plugin en base64 (getStateInformation)
  params?: { index: number; name: string }[]; // nombres de parámetros conocidos
  desc?: NativePluginDesc; // descripción completa para volver a crearlo
  values?: Record<number, number>; // últimos valores (0..1) de los parámetros, para la interfaz y la automatización
}

/** Descripción de un plugin tal como la devuelve el escaneo de pulsar-host. */
export interface NativePluginDesc {
  id: string; name: string; descriptiveName?: string; format: string; category: string; manufacturer: string; version: string;
  fileOrIdentifier: string; uniqueId: number; deprecatedUid: number; isInstrument: boolean; inputs: number; outputs: number;
}

export function beatTicks(p: Pick<Project, 'timeSig'>): number {
  return (PPQ * 4) / p.timeSig[1];
}
export function barTicks(p: Pick<Project, 'timeSig'>): number {
  return beatTicks(p) * p.timeSig[0];
}
