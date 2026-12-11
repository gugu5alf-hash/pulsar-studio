import { useRef, useState } from 'react';
import { nativeInstrumentMenu } from './NativePlugins';
import { useStore, getState, setState, mutate, mutateSilent, openWindow, openPlugin, checkpoint, hint, currentPattern } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { Knob, NumBox, IBtn } from '../components/Controls';
import { STEP_TICKS, type Channel } from '../../state/types';
import { fmtDb, fmtPan, PALETTE } from '../../util/misc';
import { addChannel, cloneChannel, deleteChannels, renameChannel, moveChannel, setChannelSample, setPatternLength, clonePattern, createAutomation } from '../../state/actions';
import { useTicker } from '../ticker';
import { patternLength } from '../../audio/sequence';
import { getDrag, endDrag, hasFiles } from '../dnd';
import { importAudioFiles } from '../../project/io';
import { SYNTH_PRESETS } from '../../state/defaults';
import { FX_PRESETS } from '../../state/fxpresets';
import { engine } from '../../audio/engine';
import { addInstrumentChannel } from '../instrumentsUi';
import { useInstruments, refOf } from '../../instruments/library';
import { showMenu, type MenuItem } from '../dialog';

function instrumentMenu(): MenuItem[] {
  const { builtin, user } = useInstruments.getState();
  const cats = [...new Set(builtin.map((e) => e.category))];
  const items: MenuItem[] = cats.map((c) => ({ label: c, submenu: builtin.filter((e) => e.category === c).map((e) => ({ label: e.name, action: () => addInstrumentChannel(refOf('lib', e.id), e.name) })) }));
  if (user.length) items.push({ label: 'Importados', submenu: user.map((e) => ({ label: e.name, action: () => addInstrumentChannel(refOf('user', e.id), e.name) })) });
  if (!items.length) items.push({ label: 'Biblioteca no disponible', disabled: true });
  return items;
}

/** Posición relativa al patrón actual (o -1 si el patrón no suena ahora). */
export function patternPlayPos(tick: number): number {
  const s = getState();
  const p = s.project;
  const pat = currentPattern(p);
  const L = patternLength(p, pat);
  if (s.mode === 'pattern') return tick % L;
  const c = p.clips.find((c) => c.kind === 'pattern' && c.patternId === pat.id && tick >= c.start && tick < c.start + c.length);
  if (!c) return -1;
  return (tick - c.start + c.offset) % L;
}

let paintState: boolean | null = null;

function StepRow({ ch, patId }: { ch: Channel; patId: string }) {
  const steps = useStore((s) => s.project.patterns.find((x) => x.id === patId)?.steps[ch.id]);
  const len = useStore((s) => s.project.patterns.find((x) => x.id === patId)?.length ?? 16);
  const setStep = (i: number, on: boolean) => mutateSilent((d) => {
    const pt = d.patterns.find((x) => x.id === patId)!;
    const arr = (pt.steps[ch.id] ??= []);
    while (arr.length <= i) arr.push({ on: false, vel: 0.78 });
    arr[i] = { ...arr[i], on };
  });
  const cells = [];
  for (let i = 0; i < len; i++) {
    const st = steps?.[i];
    const on = !!st?.on;
    if (i && i % 4 === 0) cells.push(<div key={'g' + i} className="step-gap" style={{ width: 1 }} />);
    cells.push(
      <div key={i} data-i={i} className={`step g${Math.floor(i / 4) % 2} ${on ? 'on' : ''}`}
        onPointerDown={(e) => {
          e.preventDefault();
          checkpoint(e.button === 2 ? 'Borrar step' : 'Editar steps');
          paintState = e.button === 2 ? false : !on;
          setStep(i, paintState);
          if (paintState && ch) engine.previewNote(ch.id, ch.sampler.root, st?.vel ?? 0.78);
          const up = () => { paintState = null; window.removeEventListener('pointerup', up); };
          window.addEventListener('pointerup', up);
          (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
        }}
        onPointerEnter={() => { if (paintState !== null) setStep(i, paintState); }}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={(e) => {
          if (!on) return;
          e.stopPropagation();
          mutate('Velocidad del step', (d) => { const s = d.patterns.find((x) => x.id === patId)!.steps[ch.id][i]; s.vel = Math.max(0.05, Math.min(1, s.vel - Math.sign(e.deltaY) * 0.05)); });
          hint(`Velocidad: ${Math.round(((steps?.[i]?.vel ?? 0.78) - Math.sign(e.deltaY) * 0.05) * 100)}%`);
        }}
        onMouseEnter={() => hint(`Step ${i + 1}${on ? ` · velocidad ${Math.round((st?.vel ?? 0) * 100)}%` : ''} · clic: activar · clic der.: borrar · arrastrar: pintar · rueda: velocidad`)}>
        {on && <div className="velbar" style={{ width: `${(st?.vel ?? 0.78) * 100}%`, right: 'auto' }} />}
      </div>,
    );
  }
  return <div className="steps">{cells}</div>;
}

function MiniRoll({ ch, patId }: { ch: Channel; patId: string }) {
  const notes = useStore((s) => s.project.patterns.find((x) => x.id === patId)?.notes[ch.id]) ?? [];
  const p = useStore((s) => s.project);
  const pat = p.patterns.find((x) => x.id === patId)!;
  const L = patternLength(p, pat);
  const width = pat.length * 20 + Math.floor(pat.length / 4) * 1;
  const keys = notes.map((n) => n.key);
  const lo = Math.min(...keys, 60) - 1, hi = Math.max(...keys, 60) + 1;
  return (
    <div className="miniroll" style={{ width }} onClick={() => { setState({ pianoChannel: ch.id, selectedChannel: ch.id }); openWindow('pianoRoll'); }}
      onMouseEnter={() => hint(`${notes.length} notas en el Piano Roll · clic para editar`)}>
      {notes.map((n) => <div key={n.id} className="mn" style={{ left: (n.start / L) * width, width: Math.max(2, (n.len / L) * width - 1), top: 2 + (1 - (n.key - lo) / (hi - lo)) * 16, background: ch.color }} />)}
    </div>
  );
}

function channelMenu(ch: Channel): MenuItem[] {
  const p = getState().project;
  return [
    { label: ch.name, disabled: true },
    { separator: true },
    { label: 'Abrir ventana del canal', action: () => openPlugin(`ch:${ch.id}`) },
    { label: 'Editar en Piano Roll', shortcut: 'F7', action: () => { setState({ pianoChannel: ch.id, selectedChannel: ch.id }); openWindow('pianoRoll'); } },
    { label: 'Renombrar…', shortcut: 'F2', action: () => renameChannel(ch.id) },
    { label: 'Color', submenu: PALETTE.map((c) => ({ label: c, color: c, action: () => mutate('Color de canal', (d) => { d.channels.find((x) => x.id === ch.id)!.color = c; }) })) },
    { label: 'Clonar canal', shortcut: 'Alt+C', action: () => cloneChannel(ch.id) },
    { label: 'Eliminar canal', shortcut: 'Alt+Supr', action: () => deleteChannels(getState().selectedChannels.includes(ch.id) ? getState().selectedChannels : [ch.id]) },
    { separator: true },
    { label: 'Rellenar cada 2 steps', action: () => fill(ch.id, 2) },
    { label: 'Rellenar cada 4 steps', action: () => fill(ch.id, 4) },
    { label: 'Rellenar cada 8 steps', action: () => fill(ch.id, 8) },
    { label: 'Desplazar steps a la derecha', action: () => shift(ch.id, 1) },
    { label: 'Desplazar steps a la izquierda', action: () => shift(ch.id, -1) },
    { label: 'Limpiar steps y notas', action: () => mutate('Limpiar canal', (d) => { const pt = currentPattern(d); pt.steps[ch.id] = (pt.steps[ch.id] ?? []).map((s) => ({ ...s, on: false })); pt.notes[ch.id] = []; }) },
    { separator: true },
    { label: 'Enviar a pista del mixer', submenu: p.mixer.map((m) => ({ label: `${m.id === 0 ? 'M' : m.id} · ${m.name}`, checked: ch.mixerTrack === m.id, action: () => mutate('Enrutar canal', (d) => { d.channels.find((x) => x.id === ch.id)!.mixerTrack = m.id; }) })) },
    { label: 'Subir', action: () => moveChannel(ch.id, -1) },
    { label: 'Bajar', action: () => moveChannel(ch.id, 1) },
    { separator: true },
    { label: 'Automatizar volumen', action: () => createAutomation(`ch:${ch.id}:vol`) },
    { label: 'Automatizar paneo', action: () => createAutomation(`ch:${ch.id}:pan`) },
  ];
}

function fill(id: string, every: number) {
  mutate(`Rellenar cada ${every}`, (d) => { const pt = currentPattern(d); pt.steps[id] = Array.from({ length: pt.length }, (_, i) => ({ on: i % every === 0, vel: pt.steps[id]?.[i]?.vel ?? 0.78 })); });
}
function shift(id: string, dir: number) {
  mutate('Desplazar steps', (d) => { const pt = currentPattern(d); const a = pt.steps[id] ?? []; const L = pt.length; pt.steps[id] = Array.from({ length: L }, (_, i) => a[(i - dir + L) % L] ?? { on: false, vel: 0.78 }); });
}

function Row({ ch, patId, sel, multiSel }: { ch: Channel; patId: string; sel: boolean; multiSel: boolean }) {
  const hasNotes = useStore((s) => (s.project.patterns.find((x) => x.id === patId)?.notes[ch.id]?.length ?? 0) > 0);
  const [dropOver, setDropOver] = useState(false);
  return (
    <div className={`rack-row ${sel ? 'sel' : ''}`} data-ch={ch.id} style={dropOver ? { outline: '1px solid #f2994a' } : undefined}
      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDropOver(true); }} onDragLeave={() => setDropOver(false)}
      onDrop={async (e) => {
        e.preventDefault(); e.stopPropagation(); setDropOver(false);
        const d = getDrag(e); endDrag();
        if (d?.kind === 'sample') setChannelSample(ch.id, d.id, d.name);
        else if (e.dataTransfer.files.length) { const refs = await importAudioFiles(e.dataTransfer.files); if (refs[0]) setChannelSample(ch.id, refs[0].id, refs[0].name); }
      }}>
      <div className={`led ${ch.mute ? 'off' : ''}`} title="Silenciar canal (clic) · clic der.: solo"
        onClick={() => mutate(ch.mute ? 'Activar canal' : 'Silenciar canal', (d) => { const c = d.channels.find((x) => x.id === ch.id)!; c.mute = !c.mute; })}
        onContextMenu={(e) => { e.preventDefault(); mutate('Solo de canal', (d) => { const solo = d.channels.every((c) => c.id === ch.id ? !c.mute : c.mute); d.channels.forEach((c) => (c.mute = solo ? false : c.id !== ch.id)); }); }}
        onMouseEnter={() => hint('Mute del canal · clic der.: solo')} />
      <Knob name={`${ch.name} paneo`} value={ch.pan} min={-1} max={1} def={0} bipolar size={20} fmt={fmtPan} automation={`ch:${ch.id}:pan`}
        onChange={(v) => mutateSilent((d) => { d.channels.find((x) => x.id === ch.id)!.pan = v; })} />
      <Knob name={`${ch.name} volumen`} value={ch.vol} min={0} max={1.25} def={0.78} size={20} fmt={fmtDb} automation={`ch:${ch.id}:vol`}
        onChange={(v) => mutateSilent((d) => { d.channels.find((x) => x.id === ch.id)!.vol = v; })} />
      <NumBox name="Pista del mixer" value={ch.mixerTrack} min={0} max={getState().project.mixer.length - 1} width={24} fmt={(v) => (v === 0 ? 'M' : String(v))}
        onChange={(v) => mutateSilent((d) => { d.channels.find((x) => x.id === ch.id)!.mixerTrack = v; })} />
      <div className="chname" onClick={(e) => {
        if (e.ctrlKey || e.metaKey) { const cur = getState().selectedChannels; setState({ selectedChannels: cur.includes(ch.id) ? cur.filter((x) => x !== ch.id) : [...cur, ch.id] }); return; }
        setState({ selectedChannel: ch.id, pianoChannel: ch.id });
        openPlugin(`ch:${ch.id}`);
      }} onContextMenu={(e) => { e.preventDefault(); setState({ selectedChannel: ch.id }); showMenu(e, channelMenu(ch)); }}
        onMouseEnter={() => hint(`${ch.name} · ${ch.kind === 'synth' ? 'Tri-Synth' : ch.kind === 'plugin' ? 'instrumento nativo' : ch.kind === 'multi' ? `instrumento ${ch.instrumentName ?? ch.instrumentId ?? ''}` : 'Sampler'} → mixer ${ch.mixerTrack || 'Master'} · clic: abrir · clic der.: menú · Ctrl+clic: selección múltiple`)}>
        <span className="cbar" style={{ background: ch.color }} />{ch.name}
      </div>
      {hasNotes ? <MiniRoll ch={ch} patId={patId} /> : <StepRow ch={ch} patId={patId} />}
      <div className={`selbar ${sel || multiSel ? 'on' : ''}`} title="Seleccionar canal"
        onClick={(e) => {
          if (e.shiftKey || e.ctrlKey) { const cur = getState().selectedChannels; setState({ selectedChannels: cur.includes(ch.id) ? cur.filter((x) => x !== ch.id) : [...cur, ch.id] }); }
          else setState({ selectedChannel: ch.id, pianoChannel: ch.id, selectedChannels: [ch.id] });
        }} />
    </div>
  );
}

export function ChannelRack() {
  const channels = useStore((s) => s.project.channels);
  const pat = useStore((s) => currentPattern(s.project));
  const swing = useStore((s) => s.project.swing);
  const selected = useStore((s) => s.selectedChannel);
  const multi = useStore((s) => s.selectedChannels);
  const ref = useRef<HTMLDivElement>(null);
  const lastStep = useRef(-2);
  const [over, setOver] = useState(false);

  useTicker((tick, playing) => {
    const el = ref.current; if (!el) return;
    const pos = playing ? patternPlayPos(tick) : -1;
    const step = pos < 0 ? -1 : Math.floor(pos / STEP_TICKS);
    if (step === lastStep.current) return;
    el.querySelectorAll('.step.play').forEach((x) => x.classList.remove('play'));
    if (step >= 0) el.querySelectorAll(`.step[data-i="${step}"]`).forEach((x) => x.classList.add('play'));
    lastStep.current = step;
  });

  const addMenu = (e: React.MouseEvent) => showMenu(e, [
    { label: 'Sampler (vacío)', action: () => addChannel('sampler') },
    { label: 'Tri-Synth', submenu: SYNTH_PRESETS.map((p) => ({ label: p.name, action: () => addChannel('synth', { name: p.name, synth: p.params }) })) },
    { label: 'Instrumento multisample', submenu: instrumentMenu() },
    { separator: true },
    ...nativeInstrumentMenu(),
  ]);

  return (
    <Window id="channelRack" title={<>Channel rack <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {pat.name}</span></>} icon={Icon.rack} minW={420}>
      <div className="toolbar">
        <span className="lbl">Swing</span>
        <Knob name="Swing" value={swing} min={0} max={1} def={0} size={20} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => mutateSilent((d) => { d.swing = v; })} />
        <div className="sep" />
        <span className="lbl">Steps</span>
        <select className="sel" value={pat.length} onChange={(e) => setPatternLength(+e.target.value)} onMouseEnter={() => hint('Longitud del patrón en steps')}>
          {[4, 8, 12, 16, 24, 32, 48, 64].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <IBtn icon={Icon.plus} title="Añadir canal" onClick={addMenu} />
        <IBtn icon={<span style={{ fontSize: 9 }}>CLN</span>} title="Clonar patrón actual" onClick={() => clonePattern()} />
        <div className="sep" />
        <IBtn icon={Icon.piano} title="Abrir Piano Roll del canal seleccionado (F7)" onClick={() => openWindow('pianoRoll')} />
        <IBtn icon={Icon.erase} title="Limpiar el patrón actual" onClick={() => mutate('Limpiar patrón', (d) => { const pt = currentPattern(d); for (const k of Object.keys(pt.steps)) pt.steps[k] = pt.steps[k].map((s) => ({ ...s, on: false })); pt.notes = {}; })} />
        <span style={{ flex: 1 }} />
        <span className="lbl">{channels.length} canales</span>
      </div>
      <div className={`rack ${over ? 'drop-target' : ''}`} ref={ref}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={async (e) => {
          e.preventDefault(); setOver(false);
          const d = getDrag(e); endDrag();
          if (d?.kind === 'sample') addChannel('sampler', { name: d.name, sampleId: d.id });
          else if (d?.kind === 'synth') { const pr = SYNTH_PRESETS[d.preset]; addChannel('synth', { name: pr.name, synth: pr.params }); }
          else if (d?.kind === 'instrument') addInstrumentChannel(d.ref, d.name);
          else if (d?.kind === 'fxpreset') hint(`Los efectos van en el Mixer: ${FX_PRESETS[d.index].name}`);
          else if (hasFiles(e) || e.dataTransfer.files.length) { const refs = await importAudioFiles(e.dataTransfer.files); refs.forEach((r) => addChannel('sampler', { name: r.name, sampleId: r.id })); }
        }}>
        {channels.map((ch) => <Row key={ch.id} ch={ch} patId={pat.id} sel={selected === ch.id} multiSel={multi.includes(ch.id)} />)}
        <div className="rack-foot"><div className="addbtn" onClick={addMenu} title="Añadir canal (o arrastra un sample aquí)">+</div></div>
      </div>
    </Window>
  );
}
