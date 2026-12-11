import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, getState, setState, hint, replaceProject, toast } from '../state/store';
import { BUILTINS, builtinId, getPeaks, onSamplesChanged, getSample } from '../audio/samples';
import { engine } from '../audio/engine';
import { Icon } from './components/Icons';
import { SYNTH_PRESETS } from '../state/defaults';
import { FX_PRESETS } from '../state/fxpresets';
import { addChannel, applyFxPreset, setChannelSample, selectPattern } from '../state/actions';
import { setDrag, endDrag, hasFiles } from './dnd';
import { showMenu, askConfirm } from './dialog';
import { deleteFromLibrary, importAudioFiles, listLibrary, loadFromLibrary, onLibraryChanged, loadUserSamplesFromDb, type LibEntry } from '../project/io';
import { demoProject } from '../state/demo';
import { cmd } from './commands';
import { placeAudioClip } from './playlistOps';
import { useInstrumentNodes } from './instrumentsUi';

type Node = { id: string; label: string; icon?: React.ReactElement; children?: Node[]; onClick?: () => void; onDouble?: () => void; onMenu?: (e: React.MouseEvent) => void; drag?: (e: React.DragEvent) => void; sampleId?: string; count?: number };

function sampleNode(id: string, name: string): Node {
  return {
    id: 'smp:' + id, label: name, icon: Icon.wave, sampleId: id,
    onClick: () => { engine.previewSample(id); hint(`Previsualizar: ${name} · doble clic: nuevo canal · arrastrar al Channel Rack o al Playlist`); },
    onDouble: () => addChannel('sampler', { name, sampleId: id }),
    drag: (e) => setDrag(e, { kind: 'sample', id, name }),
    onMenu: (e) => showMenu(e, [
      { label: 'Previsualizar', action: () => engine.previewSample(id) },
      { label: 'Abrir en un canal nuevo', action: () => addChannel('sampler', { name, sampleId: id }) },
      { label: 'Cargar en el canal seleccionado', disabled: !getState().selectedChannel, action: () => setChannelSample(getState().selectedChannel!, id, name) },
      { label: 'Añadir al Playlist como clip de audio', action: () => placeAudioClip(id, name) },
    ]),
  };
}

export function Browser() {
  const width = useStore((s) => s.browserWidth);
  const projSamples = useStore((s) => s.project.samples);
  const patterns = useStore((s) => s.project.patterns);
  const curPat = useStore((s) => s.project.currentPattern);
  const selMixer = useStore((s) => s.selectedMixer);
  const [open, setOpen] = useState<Record<string, boolean>>({ drums: true, kicks: true });
  const [sel, setSel] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [lib, setLib] = useState<LibEntry[]>([]);
  const [userSamples, setUserSamples] = useState<{ id: string; name: string }[]>([]);
  const [, force] = useState(0);
  const [over, setOver] = useState(false);
  const selSample = useRef<string | null>(null);
  const instNode = useInstrumentNodes();

  useEffect(() => { const r = () => listLibrary().then(setLib); r(); return onLibraryChanged(r); }, []);
  useEffect(() => onSamplesChanged(() => force((x) => x + 1)), []);
  useEffect(() => { loadUserSamplesFromDb().then(setUserSamples); }, [projSamples]);

  const tree: Node[] = useMemo(() => {
    const folder = (key: string): Node[] => BUILTINS.filter((b) => b.folder === key).map((b) => sampleNode(builtinId(b.key), b.name));
    const userIds = new Set(userSamples.map((u) => u.id));
    const inProj = projSamples.filter((s) => s.source === 'user' && !userIds.has(s.id));
    return [
      { id: 'cur', label: 'Proyecto actual', icon: Icon.star, children: [
        { id: 'cur-pat', label: 'Patterns', icon: Icon.folder, children: patterns.map((p) => ({ id: 'pat:' + p.id, label: p.name + (p.id === curPat ? '  ◂' : ''), icon: Icon.rack, onClick: () => selectPattern(p.id) })) },
        { id: 'cur-smp', label: 'Samples usados', icon: Icon.folder, children: projSamples.filter((s) => getSample(s.id)).map((s) => sampleNode(s.id, getSample(s.id)!.name)) },
      ] },
      { id: 'drums', label: 'Drums', icon: Icon.drum, children: [
        { id: 'kicks', label: 'Kicks', icon: Icon.folder, children: folder('Kicks') },
        { id: 'snares', label: 'Snares', icon: Icon.folder, children: folder('Snares') },
        { id: 'claps', label: 'Claps', icon: Icon.folder, children: folder('Claps') },
        { id: 'hats', label: 'Hi-hats', icon: Icon.folder, children: folder('Hi-hats') },
        { id: 'perc', label: 'Percussion', icon: Icon.folder, children: folder('Percussion') },
      ] },
      { id: 'samples', label: 'Samples', icon: Icon.wave, children: folder('Samples') },
      { id: 'user', label: 'Mis samples (importados)', icon: Icon.import, children: [
        { id: 'imp', label: 'Importar archivos de audio…', icon: Icon.plus, onClick: cmd.importAudio },
        ...[...userSamples, ...inProj].map((u) => sampleNode(u.id, u.name)),
      ] },
      instNode as Node,
      { id: 'inst', label: 'Instruments', icon: Icon.synth, children: [
        { id: 'inst-sampler', label: 'Sampler (vacío)', icon: Icon.wave, onClick: () => hint('Doble clic o arrastrar para crear un canal Sampler'), onDouble: () => addChannel('sampler') },
        ...SYNTH_PRESETS.map((p, i) => ({
          id: 'syn:' + i, label: `Tri-Synth · ${p.name}`, icon: Icon.synth,
          onClick: () => hint(`Preset ${p.name} · doble clic o arrastrar al Channel Rack`),
          onDouble: () => addChannel('synth', { name: p.name, synth: p.params }),
          drag: (e: React.DragEvent) => setDrag(e, { kind: 'synth', preset: i }),
        })),
      ] },
      { id: 'presets', label: 'Presets (efectos)', icon: Icon.gear, children: FX_PRESETS.map((p, i) => ({
        id: 'fxp:' + i, label: p.name, icon: Icon.gear,
        onClick: () => hint(`${p.name} · doble clic: insertar en la pista seleccionada del mixer · arrastrar a un slot`),
        onDouble: () => applyFxPreset(getState().selectedMixer, p),
        drag: (e: React.DragEvent) => setDrag(e, { kind: 'fxpreset', index: i }),
      })) },
      { id: 'projects', label: 'Projects', icon: Icon.project, children: [
        { id: 'demo', label: 'Demo · Night Drive', icon: Icon.star, onDouble: async () => { if (!getState().dirty || await askConfirm('Abrir demo', 'Hay cambios sin guardar. ¿Descartarlos?')) { engine.stop(); replaceProject(demoProject()); setState({ mode: 'song' }); toast('Demo cargada: pulsa Espacio para escuchar'); } }, onClick: () => hint('Doble clic para abrir el proyecto de demostración') },
        { id: 'save-lib', label: 'Guardar proyecto actual aquí…', icon: Icon.save, onClick: cmd.saveLibrary },
        ...lib.map((l) => ({
          id: 'lib:' + l.name, label: l.name, icon: Icon.project,
          onClick: () => hint(`${l.name} · guardado ${new Date(l.savedAt).toLocaleString()} · doble clic para abrir`),
          onDouble: async () => { if (!getState().dirty || await askConfirm('Abrir proyecto', 'Hay cambios sin guardar. ¿Descartarlos?')) { engine.stop(); await loadFromLibrary(l.name); } },
          onMenu: (e: React.MouseEvent) => showMenu(e, [
            { label: 'Abrir', action: async () => { engine.stop(); await loadFromLibrary(l.name); } },
            { label: 'Eliminar de la biblioteca', action: async () => { if (await askConfirm('Eliminar', `¿Eliminar "${l.name}" de la biblioteca?`)) deleteFromLibrary(l.name); } },
          ]),
        })),
      ] },
    ];
  }, [patterns, curPat, projSamples, lib, userSamples, selMixer, instNode]);

  const flt = filter.trim().toLowerCase();
  const rows: { n: Node; depth: number }[] = [];
  const walk = (ns: Node[], d: number) => {
    for (const n of ns) {
      if (n.children) {
        const sub: { n: Node; depth: number }[] = [];
        const before = rows.length;
        if (flt) { walk(n.children, d + 1); if (rows.length > before) rows.splice(before, 0, { n, depth: d }); continue; }
        rows.push({ n, depth: d });
        if (open[n.id]) walk(n.children, d + 1);
        void sub;
      } else if (!flt || n.label.toLowerCase().includes(flt)) rows.push({ n, depth: d });
    }
  };
  walk(tree, 0);

  const wave = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = wave.current; if (!c) return;
    const g = c.getContext('2d')!; const W = c.width = c.clientWidth * 2, H = c.height = c.clientHeight * 2;
    g.fillStyle = '#161a1d'; g.fillRect(0, 0, W, H);
    const id = selSample.current; const pk = id ? getPeaks(id, W) : null;
    if (!pk) { g.fillStyle = '#56606a'; g.font = '20px sans-serif'; g.fillText('Selecciona un sample', 10, H / 2 + 6); return; }
    g.fillStyle = '#f2b06e';
    for (let x = 0; x < W; x++) { const mn = pk[x * 2], mx = pk[x * 2 + 1]; g.fillRect(x, H / 2 - mx * H * 0.48, 1, Math.max(1, (mx - mn) * H * 0.48)); }
  }, [sel, width]);

  return (
    <div className="browser" style={{ width }}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) importAudioFiles(e.dataTransfer.files); }}>
      <div className="bhead"><span style={{ display: 'flex', width: 14 }}>{Icon.browser}</span> BROWSER<span style={{ flex: 1 }} />
        <button className="ibtn" title="Importar audio" onClick={cmd.importAudio}>{Icon.import}</button>
        <button className="ibtn" title="Contraer todo" onClick={() => setOpen({})}>{Icon.minus}</button>
      </div>
      <input className="bsearch" placeholder="Buscar…" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <div className="btree">
        {rows.map(({ n, depth }) => (
          <div key={n.id} className={`bnode ${n.children ? 'folder' : ''} ${sel === n.id ? 'sel' : ''}`} style={{ paddingLeft: 4 + depth * 12 }}
            draggable={!!n.drag} onDragStart={n.drag} onDragEnd={endDrag}
            onClick={() => { setSel(n.id); if (n.sampleId) selSample.current = n.sampleId; if (n.children) setOpen((o) => ({ ...o, [n.id]: !o[n.id] })); n.onClick?.(); }}
            onDoubleClick={n.onDouble} onContextMenu={(e) => { e.preventDefault(); n.onMenu?.(e); }}>
            <span className="tw">{n.children ? (open[n.id] || flt ? '▼' : '▶') : ''}</span>
            <span className="ico" style={{ color: n.children ? '#e0b47a' : '#8fa4b3' }}>{n.icon && <span style={{ display: 'flex', width: 12, height: 12 }}>{n.icon}</span>}</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{n.label}</span>
            {n.children && <span className="count">{n.children.length}</span>}
          </div>
        ))}
      </div>
      <div className={`dropzone-hint ${over ? 'over' : ''}`}>Suelta aquí archivos WAV / MP3 / OGG / FLAC para importarlos</div>
      <canvas className="bwave" ref={wave} onClick={() => selSample.current && engine.previewSample(selSample.current)} title="Forma de onda · clic para escuchar" />
    </div>
  );
}
