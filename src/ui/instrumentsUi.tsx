// Interfaz de los instrumentos multisample: nodos del Browser, importación de SFZ/SF2 y diálogo de presets SF2.
import { useState } from 'react';
import { create } from 'zustand';
import { toast, hint, getState } from '../state/store';
import { addChannel } from '../state/actions';
import { Icon } from './components/Icons';
import { setDrag } from './dnd';
import { showMenu, askConfirm } from './dialog';
import { useInstruments, refOf, importSf2, importSfz, sf2Presets, libApi, isDesktopLib, readerFromFileList, readerFromUrl, removeUserInstrument, entryOf } from '../instruments/library';
import type { LibraryEntry } from '../instruments/types';
import { engine } from '../audio/engine';

export function addInstrumentChannel(ref: string, name: string) {
  return addChannel('multi', { name, instrumentId: ref });
}

/** Nota de prueba al hacer clic en un instrumento (carga bajo demanda). */
let previewTimer: any = null;
async function previewInstrument(ref: string) {
  const st = getState();
  const tmp = st.project.channels.find((c) => c.kind === 'multi' && c.instrumentId === ref);
  if (!tmp) { hint('Doble clic o arrastrar al Channel Rack para crear un canal con este instrumento'); return; }
  const stop = engine.previewNote(tmp.id, 60, 0.8);
  clearTimeout(previewTimer); previewTimer = setTimeout(stop, 900);
}

export type BNode = { id: string; label: string; icon?: React.ReactElement; children?: BNode[]; onClick?: () => void; onDouble?: () => void; onMenu?: (e: React.MouseEvent) => void; drag?: (e: React.DragEvent) => void };

const CATS = ['Pianos', 'Guitarras', 'Bajos', 'Cuerdas', 'Vientos', 'Sintes'];
function entryNode(scope: 'lib' | 'user', e: LibraryEntry): BNode {
  const ref = refOf(scope, e.id);
  return {
    id: 'mi:' + ref, label: e.name, icon: Icon.piano,
    onClick: () => { hint(`${e.name} · ${e.zones} zonas · licencia ${e.license}${e.author ? ' · ' + e.author : ''} · doble clic: canal nuevo · arrastrar al Channel Rack`); void previewInstrument(ref); },
    onDouble: () => addInstrumentChannel(ref, e.name),
    drag: (ev) => setDrag(ev, { kind: 'instrument', ref, name: e.name }),
    onMenu: (ev) => showMenu(ev, [
      { label: 'Abrir en un canal nuevo', action: () => addInstrumentChannel(ref, e.name) },
      { label: `Licencia: ${e.license}`, disabled: true },
      ...(scope === 'user' ? [{ label: 'Eliminar instrumento importado', action: async () => { if (await askConfirm('Eliminar instrumento', `¿Eliminar "${e.name}" de los instrumentos importados?`)) await removeUserInstrument(e.id); } }] : []),
    ]),
  };
}
export function useInstrumentNodes(): BNode {
  const { builtin, user, error } = useInstruments();
  const cats = [...new Set([...CATS, ...builtin.map((e) => e.category)])];
  return {
    id: 'mlib', label: 'Instrumentos (multisample)', icon: Icon.piano, children: [
      ...(error ? [{ id: 'mlib-err', label: '⚠ ' + error, onClick: () => toast(error) }] : []),
      ...cats.filter((c) => builtin.some((e) => e.category === c)).map((c) => ({ id: 'mcat:' + c, label: c, icon: Icon.folder, children: builtin.filter((e) => e.category === c).map((e) => entryNode('lib', e)) })),
      { id: 'mcat:user', label: 'Importados', icon: Icon.import, children: [
        { id: 'imp-sfz', label: 'Importar SFZ…', icon: Icon.plus, onClick: () => void importSfzFlow() },
        { id: 'imp-sf2', label: 'Importar SoundFont (SF2)…', icon: Icon.plus, onClick: () => void importSf2Flow() },
        ...user.map((e) => entryNode('user', e)),
      ] },
    ],
  };
}

// ------------------------------------------------------------------ importación
function pickFiles(opts: { accept?: string; dir?: boolean }): Promise<File[]> {
  return new Promise((res) => {
    const inp = document.createElement('input'); inp.type = 'file';
    if (opts.accept) inp.accept = opts.accept;
    if (opts.dir) (inp as any).webkitdirectory = true;
    inp.onchange = () => res(Array.from(inp.files ?? []));
    inp.click();
  });
}
const report = (r: { name: string; zones: number; warnings: string[] }) => toast(`Instrumento importado: ${r.name} (${r.zones} zonas)${r.warnings.length ? ' · ' + r.warnings.join(' · ') : ''}`);

export async function importSfzFlow() {
  try {
    if (isDesktopLib()) {
      const p = await libApi()!.pick('sfz'); if (!p) return;
      hint('Importando SFZ…');
      const r = await importSfz(p.file, readerFromUrl(p.url), p.name);
      report(r); addInstrumentChannel(r.ref, r.name);
      return;
    }
    toast('Elige la carpeta del instrumento SFZ (la que contiene el .sfz y sus muestras)');
    const files = await pickFiles({ dir: true }); if (!files.length) return;
    const sfzs = files.filter((f) => /\.sfz$/i.test(f.name));
    if (!sfzs.length) { toast('No hay ningún archivo .sfz en esa carpeta'); return; }
    hint('Importando SFZ…');
    const read = readerFromFileList(files);
    for (const f of sfzs.slice(0, 8)) {
      const rel = ((f as any).webkitRelativePath || f.name).replace(/\\/g, '/');
      const r = await importSfz(rel, read, f.name.replace(/\.sfz$/i, ''));
      report(r);
    }
  } catch (e: any) { toast('No se pudo importar el SFZ: ' + (e?.message ?? e)); }
}

interface Sf2Dlg { open: boolean; name: string; buf: ArrayBuffer | null; presets: { index: number; name: string; bank: number; program: number }[]; info: Record<string, string> }
export const useSf2Dlg = create<Sf2Dlg>(() => ({ open: false, name: '', buf: null, presets: [], info: {} }));

export async function importSf2Flow() {
  try {
    let buf: ArrayBuffer, name: string;
    if (isDesktopLib()) {
      const p = await libApi()!.pick('sf2'); if (!p) return;
      const r = await fetch(p.url + encodeURIComponent(p.file)); buf = await r.arrayBuffer(); name = p.file;
    } else {
      const [f] = await pickFiles({ accept: '.sf2' }); if (!f) return;
      buf = await f.arrayBuffer(); name = f.name;
    }
    const { presets, info } = sf2Presets(buf);
    useSf2Dlg.setState({ open: true, name, buf, presets, info });
  } catch (e: any) { toast('No se pudo leer el SF2: ' + (e?.message ?? e)); }
}

export function Sf2Dialog() {
  const d = useSf2Dlg();
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  if (!d.open) return null;
  const close = () => { useSf2Dlg.setState({ open: false, buf: null }); setSel(new Set()); setQ(''); };
  const shown = d.presets.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));
  const go = async () => {
    if (!d.buf || !sel.size) return;
    setBusy(true);
    try {
      const res = await importSf2(d.buf, d.name, [...sel]);
      for (const r of res) report(r);
      if (res.length === 1) addInstrumentChannel(res[0].ref, res[0].name);
      close();
    } catch (e: any) { toast('Error al importar: ' + (e?.message ?? e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="modal-back" onPointerDown={close}>
      <div className="modal" style={{ width: 460 }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="mt">Importar SoundFont · {d.name}</div>
        <div className="mb">
          <div className="lbl" style={{ fontSize: 10.5 }}>{d.info.INAM ?? ''} {d.info.ICOP ? `· © ${d.info.ICOP}` : ''} · {d.presets.length} presets. Cada preset elegido se convierte en un instrumento. Comprueba que la licencia del SF2 permite usarlo.</div>
          <input type="text" placeholder="Filtrar…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <div style={{ maxHeight: 320, overflow: 'auto', background: '#171b1e', border: '1px solid #111', padding: 4 }}>
            {shown.map((p) => (
              <label key={p.index} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '1px 2px' }}>
                <input type="checkbox" checked={sel.has(p.index)} onChange={(e) => { const s = new Set(sel); if (e.target.checked) s.add(p.index); else s.delete(p.index); setSel(s); }} />
                <span style={{ color: '#8f9aa2', width: 52, fontFamily: 'var(--mono)' }}>{p.bank}:{p.program}</span>{p.name}
              </label>
            ))}
          </div>
          <div className="mbtns"><button className="tbtn" onClick={close}>Cancelar</button><button className="tbtn on" disabled={busy || !sel.size} onClick={go}>{busy ? 'Importando…' : `Importar ${sel.size || ''}`}</button></div>
        </div>
      </div>
    </div>
  );
}

/** Aviso de instrumentos que el proyecto usa y no están instalados en este equipo. */
export function missingInstruments(): string[] {
  const p = getState().project; const st = useInstruments.getState();
  if (!st.ready) return [];
  return [...new Set(p.channels.filter((c) => c.kind === 'multi' && c.instrumentId && !entryOf(c.instrumentId)).map((c) => `${c.name} (${c.instrumentName ?? c.instrumentId})`))];
}
