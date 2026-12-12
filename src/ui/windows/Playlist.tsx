import { useEffect, useRef, useState } from 'react';
import { useStore, getState, setState, mutate, mutateSilent, checkpoint, hint, openWindow, openPlugin, type Tool } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { IBtn, startDrag } from '../components/Controls';
import { PPQ, barTicks, beatTicks, type Clip } from '../../state/types';
import { SNAP_OPTIONS, snapTicks, snapFloor as gFloor, snapRound as gRound } from '../snap';
import { patternLength, songLength } from '../../audio/sequence';
import { engine } from '../../audio/engine';
import { useTicker } from '../ticker';
import { ClipCanvas } from './ClipCanvas';
import { showMenu, askText, type MenuItem } from '../dialog';
import { cmd } from '../commands';
import { getDrag, endDrag } from '../dnd';
import { importAudioFiles } from '../../project/io';
import { sampleTicksAt, placeAudioClip } from '../playlistOps';
import { getSample } from '../../audio/samples';
import { selectPattern, addPatternToPlaylist } from '../../state/actions';
import { uid, PALETTE } from '../../util/misc';
import { makeTracks } from '../../state/defaults';
import { useRec } from '../../audio/recorder';
import { gridLines, snapToMeter, meterSegments, tickToBBS } from '../../audio/tempo';
import { TempoLane } from './TempoLane';
import { openClipProps } from './ClipProps';
import { effectiveStretch } from '../../audio/stretch';
import { secondsBetween } from '../../audio/tempo';

const HEAD_W = 120;
const RULER_H = 26;
const TEMPO_H = 64;
const PICKER_W = 150;

function clipColor(c: Clip, p: ReturnType<typeof getState>['project']) {
  if (c.kind === 'pattern') return p.patterns.find((x) => x.id === c.patternId)?.color ?? '#888';
  if (c.kind === 'audio') return '#6e9fc7';
  return p.automations.find((x) => x.id === c.autoId)?.color ?? '#c9a15b';
}
function clipName(c: Clip, p: ReturnType<typeof getState>['project']) {
  if (c.kind === 'pattern') return p.patterns.find((x) => x.id === c.patternId)?.name ?? '?';
  if (c.kind === 'audio') return getSample(c.sampleId)?.name ?? 'Audio';
  return p.automations.find((x) => x.id === c.autoId)?.name ?? 'Automation';
}

export function deleteSelectedClips() {
  const sel = getState().selClips;
  if (!sel.length) return;
  mutate(`Eliminar ${sel.length} clip(s)`, (d) => { d.clips = d.clips.filter((c) => !sel.includes(c.id)); });
  setState({ selClips: [] });
}
export function duplicateSelectedClips() {
  const s = getState(); const sel = s.project.clips.filter((c) => s.selClips.includes(c.id));
  if (!sel.length) return;
  const a = Math.min(...sel.map((c) => c.start)), b = Math.max(...sel.map((c) => c.start + c.length));
  const span = Math.ceil((b - a) / barTicks(s.project)) * barTicks(s.project);
  const ids: string[] = [];
  mutate('Duplicar clips', (d) => { for (const c of sel) { const id = uid('clip'); ids.push(id); d.clips.push({ ...c, id, start: c.start + span }); } });
  setState({ selClips: ids });
}

export function Playlist() {
  const p = useStore((s) => s.project);
  const tool = useStore((s) => s.plTool);
  const snapKey = useStore((s) => s.plSnap);
  const selClips = useStore((s) => s.selClips);
  const source = useStore((s) => s.clipSource);
  const [ppb, setPpb] = useState(72); // píxeles por compás
  const [trackH, setTrackH] = useState(44);
  const [lasso, setLasso] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const phRef = useRef<HTMLDivElement>(null);
  const phRulerRef = useRef<HTMLDivElement>(null);
  const tempoRef = useRef<HTMLDivElement>(null);

  const bar = barTicks(p), beat = beatTicks(p);
  const ppt = ppb / bar;
  const grid = snapTicks(snapKey, p);
  const [showTempo, setShowTempo] = useState(() => p.tempo.length > 0);
  // snap que respeta los cambios de compás (Bar / Beat siguen al compás vigente en cada punto)
  const hasSigs = p.sigs.length > 0;
  const snapFloor = (t: number, g: number) => hasSigs && g === bar ? snapToMeter(p, t, 'bar', false) : hasSigs && g === beat && snapKey === 'beat' ? snapToMeter(p, t, 'beat', false) : gFloor(t, g);
  const snapRound = (t: number, g: number) => hasSigs && g === bar ? snapToMeter(p, t, 'bar', true) : hasSigs && g === beat && snapKey === 'beat' ? snapToMeter(p, t, 'beat', true) : gRound(t, g);
  const totalTicks = Math.max(songLength(p) + bar * 32, bar * 64);
  const W = totalTicks * ppt;
  const H = p.tracks.length * trackH;

  // sincronizar scroll de cabeceras y regla
  const onScroll = () => {
    const s = scrollRef.current!;
    if (headsRef.current) headsRef.current.scrollTop = s.scrollTop;
    if (rulerRef.current) rulerRef.current.scrollLeft = s.scrollLeft;
    if (tempoRef.current) tempoRef.current.scrollLeft = s.scrollLeft;
  };

  useTicker((tick, playing) => {
    const x = tick * ppt;
    const showSong = getState().mode === 'song' || !playing;
    if (phRef.current) { phRef.current.style.transform = `translateX(${x}px)`; phRef.current.style.display = showSong ? 'block' : 'none'; }
    if (phRulerRef.current) phRulerRef.current.style.left = `${x}px`;
    const s = scrollRef.current;
    if (playing && s && getState().prefs.followPlayhead && getState().mode === 'song') {
      if (x > s.scrollLeft + s.clientWidth - 40 || x < s.scrollLeft) s.scrollLeft = Math.max(0, x - 40);
    }
  }, [ppt]);

  // zoom con Ctrl+rueda (no pasivo)
  useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        const mx = e.clientX - r.left; const tAt = (el.scrollLeft + mx) / ppt;
        const np = Math.max(12, Math.min(600, ppb * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        setPpb(np);
        requestAnimationFrame(() => { el.scrollLeft = tAt * (np / bar) - mx; });
      } else if (e.altKey) {
        e.preventDefault();
        setTrackH((h) => Math.max(22, Math.min(120, h + (e.deltaY < 0 ? 4 : -4))));
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [ppb, ppt, bar]);

  const posFromEvent = (e: { clientX: number; clientY: number }) => {
    const r = contentRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, tick: Math.max(0, x / ppt), track: Math.max(0, Math.min(p.tracks.length - 1, Math.floor(y / trackH))) };
  };

  const sourceLength = (at = 0): number => {
    if (!source) return bar;
    if (source.kind === 'pattern') { const pat = p.patterns.find((x) => x.id === source.id); return pat ? patternLength(p, pat) : bar; }
    if (source.kind === 'audio') return sampleTicksAt(source.id, p, at);
    const a = p.automations.find((x) => x.id === source.id); return a ? Math.max(bar, a.points[a.points.length - 1]?.t ?? bar) : bar;
  };

  const placeClip = (tick: number, track: number): Clip | null => {
    if (!source) { hint('Elige un patrón o clip en la lista de la izquierda'); return null; }
    if (source.kind === 'pattern' && !p.patterns.some((x) => x.id === source.id)) return null;
    const c: Clip = {
      id: uid('clip'), kind: source.kind, track, start: snapFloor(tick, grid), length: sourceLength(snapFloor(tick, grid)), offset: 0,
      patternId: source.kind === 'pattern' ? source.id : undefined,
      sampleId: source.kind === 'audio' ? source.id : undefined,
      autoId: source.kind === 'automation' ? source.id : undefined,
    };
    mutateSilent((d) => { d.clips.push(c); });
    return c;
  };

  // ---------- interacción con el fondo ----------
  const onGridDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.clip')) return;
    const pos = posFromEvent(e);
    if (e.button === 2) { // borrar con clic derecho arrastrando
      checkpoint('Borrar clips');
      const del = (ev: { clientX: number; clientY: number }) => {
        const q = posFromEvent(ev);
        mutateSilent((d) => { d.clips = d.clips.filter((c) => !(c.track === q.track && q.tick >= c.start && q.tick < c.start + c.length)); });
      };
      startDrag(e, (_a, _b, ev) => del(ev));
      return;
    }
    if (e.button !== 0) return;
    if (tool === 'select' || e.ctrlKey) {
      const add = e.shiftKey;
      const base = add ? getState().selClips : [];
      setLasso({ x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y });
      startDrag(e, (_dx, _dy, ev) => {
        const q = posFromEvent(ev);
        setLasso({ x0: pos.x, y0: pos.y, x1: q.x, y1: q.y });
        const t0 = Math.min(pos.tick, q.tick), t1 = Math.max(pos.tick, q.tick);
        const k0 = Math.floor(Math.min(pos.y, q.y) / trackH), k1 = Math.floor(Math.max(pos.y, q.y) / trackH);
        const ids = getState().project.clips.filter((c) => c.track >= k0 && c.track <= k1 && c.start < t1 && c.start + c.length > t0).map((c) => c.id);
        setState({ selClips: [...new Set([...base, ...ids])] });
      }, () => setLasso(null));
      return;
    }
    if (tool === 'draw' || tool === 'paint') {
      checkpoint('Añadir clip');
      const c = placeClip(pos.tick, pos.track);
      if (!c) return;
      setState({ selClips: [] });
      if (tool === 'paint') {
        let last = c.start + c.length;
        startDrag(e, (_dx, _dy, ev) => {
          const q = posFromEvent(ev);
          while (q.tick >= last) { const n = placeClip(last, pos.track); if (!n) break; last = n.start + n.length; }
        });
      } else {
        startDrag(e, (_dx, _dy, ev) => {
          const q = posFromEvent(ev);
          mutateSilent((d) => { const x = d.clips.find((k) => k.id === c.id); if (x) { x.start = Math.max(0, snapFloor(q.tick, grid)); x.track = q.track; } });
        });
      }
      return;
    }
    if (tool !== 'erase' && tool !== 'slice' && tool !== 'mute') { setState({ selClips: [] }); engine.setPosition(snapFloor(pos.tick, grid)); }
  };

  // ---------- interacción con clips ----------
  const onClipDown = (e: React.PointerEvent, c: Clip, part: 'body' | 'l' | 'r' | 'title') => {
    e.stopPropagation();
    if (e.button === 2) {
      e.preventDefault();
      if (part === 'title' || tool === 'select') { clipMenu(e, c); return; }
      mutate('Eliminar clip', (d) => { d.clips = d.clips.filter((x) => x.id !== c.id); });
      return;
    }
    if (e.button !== 0) return;
    const pos = posFromEvent(e);
    if (tool === 'erase') { mutate('Eliminar clip', (d) => { d.clips = d.clips.filter((x) => x.id !== c.id); }); return; }
    if (tool === 'mute') { mutate('Silenciar clip', (d) => { const x = d.clips.find((k) => k.id === c.id)!; x.muted = !x.muted; }); return; }
    if (tool === 'slice') {
      const at = snapRound(pos.tick, grid);
      if (at <= c.start || at >= c.start + c.length) return;
      mutate('Cortar clip', (d) => {
        const x = d.clips.find((k) => k.id === c.id)!;
        const rightLen = x.start + x.length - at;
        x.length = at - x.start;
        d.clips.push({ ...x, id: uid('clip'), start: at, length: rightLen, offset: x.offset + (at - c.start) });
      });
      return;
    }
    // seleccionar
    let sel = getState().selClips;
    if (e.shiftKey && !e.altKey) sel = sel.includes(c.id) ? sel : [...sel, c.id];
    else if (!sel.includes(c.id)) sel = [c.id];
    setState({ selClips: sel, clipSource: c.kind === 'pattern' ? { kind: 'pattern', id: c.patternId! } : c.kind === 'audio' ? { kind: 'audio', id: c.sampleId! } : { kind: 'automation', id: c.autoId! } });
    if (c.kind === 'pattern' && c.patternId !== p.currentPattern) mutateSilent((d) => { d.currentPattern = c.patternId!; });
    const orig = getState().project.clips.filter((x) => sel.includes(x.id)).map((x) => ({ ...x }));
    if (part === 'r' && e.ctrlKey && c.kind === 'audio') {
      // Ctrl+arrastrar el borde derecho: estira el audio para que llene el clip
      checkpoint('Estirar clip de audio');
      const p0 = getState().project;
      const st0 = c.stretch ?? { mode: 'stretch' as const, ratio: 1, pitch: 0 };
      const r0 = effectiveStretch({ ...c, stretch: st0 }, p0)!.ratio;
      const sec0 = secondsBetween(p0, c.start, c.start + c.length);
      startDrag(e, (dx, _dy, ev) => {
        const nl = Math.max(PPQ / 4, snapRound(c.start + c.length + dx / ppt, ev.altKey ? 1 : grid) - c.start);
        const sec = secondsBetween(p0, c.start, c.start + nl);
        const ratio = Math.max(0.1, Math.min(8, Math.round(r0 * (sec / sec0) * 1e5) / 1e5));
        mutateSilent((d) => { const x = d.clips.find((k) => k.id === c.id); if (x) { x.length = nl; x.stretch = { ...st0, ratio, sampleBpm: undefined }; } });
        hint(`Time-stretch: ${(ratio * 100).toFixed(1)} % (${st0.mode === 'stretch' ? 'phase vocoder, tono intacto' : 'resample'})`);
      });
      return;
    }
    if (part === 'r') {
      checkpoint('Redimensionar clip');
      startDrag(e, (dx, _dy, ev) => {
        const dt = dx / ppt;
        mutateSilent((d) => { for (const o of orig) { const x = d.clips.find((k) => k.id === o.id); if (x) x.length = Math.max(grid, snapRound(o.start + o.length + dt, ev.altKey ? 1 : grid) - o.start); } });
      });
      return;
    }
    if (part === 'l') {
      checkpoint('Recortar clip');
      startDrag(e, (dx, _dy, ev) => {
        const dt = dx / ppt;
        mutateSilent((d) => { for (const o of orig) { const x = d.clips.find((k) => k.id === o.id); if (!x) continue; const ns = Math.min(o.start + o.length - grid, snapRound(o.start + dt, ev.altKey ? 1 : grid)); const delta = Math.max(-o.offset, ns - o.start); x.start = o.start + delta; x.offset = o.offset + delta; x.length = o.length - delta; } });
      });
      return;
    }
    // mover (Shift+Alt o Ctrl+Shift = duplicar al mover)
    const dup = e.shiftKey && (e.altKey || e.ctrlKey);
    checkpoint(dup ? 'Duplicar clips' : 'Mover clips');
    let ids = orig.map((o) => o.id);
    if (dup) {
      const nids = orig.map(() => uid('clip'));
      mutateSilent((d) => { orig.forEach((o, i) => d.clips.push({ ...o, id: nids[i] })); });
      ids = nids; setState({ selClips: nids });
    }
    const anchor = c.start;
    startDrag(e, (_dx, _dy, ev) => {
      const q = posFromEvent(ev);
      const dt = snapRound(anchor + (q.tick - pos.tick), ev.altKey ? 1 : grid) - anchor;
      const dk = q.track - pos.track;
      const minStart = Math.min(...orig.map((o) => o.start)), minTr = Math.min(...orig.map((o) => o.track)), maxTr = Math.max(...orig.map((o) => o.track));
      const dtc = Math.max(-minStart, dt), dkc = Math.max(-minTr, Math.min(getState().project.tracks.length - 1 - maxTr, dk));
      mutateSilent((d) => { orig.forEach((o, i) => { const x = d.clips.find((k) => k.id === ids[i]); if (x) { x.start = o.start + dtc; x.track = o.track + dkc; } }); });
    });
  };

  const clipMenu = (e: React.MouseEvent, c: Clip) => {
    const items: MenuItem[] = [
      { label: clipName(c, p), disabled: true }, { separator: true },
      { label: c.muted ? 'Activar' : 'Silenciar', action: () => mutate('Silenciar clip', (d) => { const x = d.clips.find((k) => k.id === c.id)!; x.muted = !x.muted; }) },
      { label: 'Duplicar', shortcut: 'Ctrl+B', action: () => { setState({ selClips: [c.id] }); duplicateSelectedClips(); } },
      { label: 'Eliminar', shortcut: 'Supr', action: () => mutate('Eliminar clip', (d) => { d.clips = d.clips.filter((x) => x.id !== c.id); }) },
      { label: 'Ajustar longitud al contenido', action: () => mutate('Longitud de clip', (d) => { const x = d.clips.find((k) => k.id === c.id)!; x.offset = 0; x.length = c.kind === 'pattern' ? patternLength(d, d.patterns.find((pp) => pp.id === c.patternId)!) : c.kind === 'audio' ? sampleTicksAt(c.sampleId!, d, x.start, effectiveStretch(x, d)?.ratio ?? 1) : x.length; }) },
    ];
    if (c.kind === 'pattern') items.push({ separator: true },
      { label: 'Abrir patrón en Channel Rack', action: () => { selectPattern(c.patternId!); openWindow('channelRack'); } },
      { label: 'Renombrar patrón…', action: async () => { const pat = p.patterns.find((x) => x.id === c.patternId)!; const n = await askText('Renombrar patrón', pat.name); if (n) mutate('Renombrar patrón', (d) => { d.patterns.find((x) => x.id === c.patternId)!.name = n; }); } },
      { label: 'Eliminar patrón (y todos sus clips)…', disabled: p.patterns.length <= 1, action: () => void cmd.deletePattern(c.patternId!) },
      { label: 'Hacer único (copia independiente)', action: () => {
        const src = p.patterns.find((x) => x.id === c.patternId)!; const nid = uid('pat');
        mutate('Hacer único', (d) => { const cp = structuredClone(src); cp.id = nid; cp.name = src.name + ' (único)'; d.patterns.push(cp); d.clips.find((k) => k.id === c.id)!.patternId = nid; });
      } });
    if (c.kind === 'automation') items.push({ separator: true }, { label: 'Editar automatización…', action: () => openPlugin(`auto:${c.autoId}`) });
    if (c.kind === 'audio') items.push({ separator: true },
      { label: 'Propiedades / time-stretch…', action: () => openClipProps(c.id) },
      { label: 'Previsualizar sample', action: () => engine.previewSample(c.sampleId!) });
    showMenu(e, items);
  };

  // ---------- regla ----------
  const onRulerDown = (e: React.PointerEvent) => {
    const r = rulerRef.current!.getBoundingClientRect();
    const tickAt = (cx: number) => Math.max(0, (cx - r.left + rulerRef.current!.scrollLeft) / ppt);
    if (e.button === 2) return;
    const t0 = snapFloor(tickAt(e.clientX), grid);
    let dragged = false;
    startDrag(e, (dx, _dy, ev) => {
      if (Math.abs(dx) < 4 && !dragged) return;
      if (!dragged) checkpoint('Bucle de sección');
      dragged = true;
      const t1 = snapRound(tickAt(ev.clientX), grid);
      mutateSilent((d) => { d.loop = { enabled: true, start: Math.min(t0, t1), end: Math.max(t0, t1, Math.min(t0, t1) + grid) }; });
    }, () => { if (!dragged) engine.setPosition(t0); else hint('Bucle de sección definido · doble clic en la barra naranja para activarlo/desactivarlo'); });
    if (!engine.playing) engine.setPosition(t0);
  };
  const rulerMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const r = rulerRef.current!.getBoundingClientRect();
    const t = snapFloor(Math.max(0, (e.clientX - r.left + rulerRef.current!.scrollLeft) / ppt), grid);
    const bbs = tickToBBS(p, t);
    const sigHere = p.sigs.find((x) => x.bar === bbs.bar);
    const askSig = async (barN: number, cur: string) => {
      const v = await askText(`Compás a partir del compás ${barN + 1} (ej. 3/4, 7/8)`, cur);
      const m = /^\s*(\d{1,2})\s*\/\s*(1|2|4|8|16|32)\s*$/.exec(v ?? '');
      if (!v) return;
      if (!m || +m[1] < 1) { hint('Formato no válido: usa numerador/denominador, p. ej. 7/8'); return; }
      const num = +m[1], den = +m[2];
      if (barN === 0) { mutate('Compás', (d) => { d.timeSig = [num, den]; }); return; }
      mutate('Cambio de compás', (d) => { d.sigs = d.sigs.filter((x) => x.bar !== barN); d.sigs.push({ id: uid('sig'), bar: barN, num, den }); d.sigs.sort((a, b) => a.bar - b.bar); });
    };
    showMenu(e, [
      { label: `Cambio de compás en el compás ${bbs.bar + 1}…`, action: () => askSig(bbs.bar, `${bbs.num}/${bbs.den}`) },
      ...(sigHere ? [{ label: `Eliminar cambio de compás (${sigHere.num}/${sigHere.den})`, action: () => mutate('Eliminar cambio de compás', (d) => { d.sigs = d.sigs.filter((x) => x.id !== sigHere.id); }) }] : []),
      { label: 'Cambio de tempo aquí…', action: async () => { const v = parseFloat((await askText('Tempo (BPM) desde esta posición', String(Math.round(p.bpm)))) ?? ''); if (v >= 20 && v <= 400) { mutate('Cambio de tempo', (d) => { d.tempo = d.tempo.filter((x) => x.tick !== t); d.tempo.push({ id: uid('tp'), tick: t, bpm: v, ramp: false }); d.tempo.sort((a, b) => a.tick - b.tick); }); setShowTempo(true); } } },
      { separator: true },
      { label: 'Añadir marcador / sección aquí…', action: async () => { const n = await askText('Nombre de la sección', `Sección ${p.markers.length + 1}`); if (n) mutate('Añadir marcador', (d) => { d.markers.push({ id: uid('mk'), tick: t, name: n }); d.markers.sort((a, b) => a.tick - b.tick); }); } },
      { label: p.loop.enabled ? 'Desactivar bucle de sección' : 'Activar bucle de sección', action: () => mutate('Bucle', (d) => { d.loop.enabled = !d.loop.enabled; }) },
      { label: 'Bucle desde aquí (4 compases)', action: () => mutate('Bucle', (d) => { d.loop = { enabled: true, start: t, end: t + bar * 4 }; }) },
      { label: 'Ir a esta posición', action: () => engine.setPosition(t) },
    ]);
  };

  // ---------- cabeceras de pistas ----------
  const trackMenu = (e: React.MouseEvent, i: number) => {
    e.preventDefault();
    const tr = p.tracks[i];
    showMenu(e, [
      { label: tr.name, disabled: true }, { separator: true },
      { label: 'Renombrar…', action: async () => { const n = await askText('Nombre de la pista', tr.name); if (n) mutate('Renombrar pista', (d) => { d.tracks[i].name = n; }); } },
      { label: 'Grabar audio en esta pista…', action: () => { useRec.setState({ track: i }); openWindow('recorder'); } },
      { label: tr.mute ? 'Activar pista' : 'Silenciar pista', action: () => mutate('Mute pista', (d) => { d.tracks[i].mute = !d.tracks[i].mute; }) },
      { label: 'Color', submenu: PALETTE.map((c) => ({ label: c, color: c, action: () => mutate('Color de pista', (d) => { d.tracks[i].color = c; }) })) },
      { label: 'Audio de esta pista → mixer', submenu: p.mixer.map((m) => ({ label: `${m.id === 0 ? 'M' : m.id} · ${m.name}`, checked: tr.mixer === m.id, action: () => mutate('Enrutar pista de audio', (d) => { d.tracks[i].mixer = m.id; }) })) },
      { separator: true },
      { label: 'Insertar pista', action: () => mutate('Insertar pista', (d) => { d.tracks.splice(i, 0, makeTracks(1)[0]); d.clips.forEach((c) => { if (c.track >= i) c.track++; }); }) },
      { label: 'Eliminar pista', action: () => mutate('Eliminar pista', (d) => { d.tracks.splice(i, 1); d.clips = d.clips.filter((c) => c.track !== i); d.clips.forEach((c) => { if (c.track > i) c.track--; }); }) },
      { label: 'Añadir 8 pistas', action: () => mutate('Añadir pistas', (d) => { d.tracks.push(...makeTracks(8).map((t, k) => ({ ...t, name: `Track ${d.tracks.length + k + 1}` }))); }) },
    ]);
  };

  // ---------- soltar desde el Browser ----------
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const pos = posFromEvent(e);
    const t = snapFloor(pos.tick, grid);
    const d = getDrag(e); endDrag();
    if (d?.kind === 'sample') placeAudioClip(d.id, d.name, t, pos.track);
    else if (e.dataTransfer.files.length) {
      const refs = await importAudioFiles(e.dataTransfer.files);
      let at = t;
      for (const r of refs) { placeAudioClip(r.id, r.name, at, pos.track); at += sampleTicksAt(r.id, getState().project, at); }
    }
  };

  // regla: marcas de compás
  const gl = gridLines(p, totalTicks);
  const barLabelsEvery = ppb < 24 ? 8 : ppb < 40 ? 4 : ppb < 70 ? 2 : 1;
  const rulerMarks = [];
  for (const b of gl.bars) {
    if (b.sig) rulerMarks.push(<div key={b.bar} className="bar sigchg" style={{ left: b.tick * ppt }}>{b.bar + 1}<span className="sig">{b.sig}</span></div>);
    else if (b.bar % barLabelsEvery === 0) rulerMarks.push(<div key={b.bar} className="bar" style={{ left: b.tick * ppt }}>{b.bar + 1}</div>);
    else if (ppb > 30) rulerMarks.push(<div key={b.bar} className="bar minor" style={{ left: b.tick * ppt }} />);
  }
  const beatPx = beat * ppt;
  const bgStyle = {
    width: W, height: H,
    backgroundImage: [
      `repeating-linear-gradient(to bottom, transparent 0, transparent ${trackH - 1}px, #1f2427 ${trackH - 1}px, #1f2427 ${trackH}px)`,
      ...(hasSigs ? [] : [
        `repeating-linear-gradient(to right, #20262a 0, #20262a 1px, transparent 1px, transparent ${ppb}px)`,
        beatPx > 6 ? `repeating-linear-gradient(to right, #2c3338 0, #2c3338 1px, transparent 1px, transparent ${beatPx}px)` : 'none',
        `repeating-linear-gradient(to right, #343b41 0, #343b41 ${ppb * 4}px, #30373c ${ppb * 4}px, #30373c ${ppb * 8}px)`,
      ]),
    ].join(','),
    backgroundColor: hasSigs ? '#30373c' : undefined,
  };
  // con cambios de compás la rejilla vertical se dibuja compás a compás
  const meterGrid = hasSigs ? (
    <svg className="grid-meter" width={W} height={H} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
      {gl.bars.map((b, i) => i % 8 < 4 ? <rect key={'r' + b.bar} x={b.tick * ppt} y={0} width={((gl.bars[i + 1]?.tick ?? totalTicks) - b.tick) * ppt} height={H} fill="#343b41" /> : null)}
      {beatPx > 6 && gl.beats.map((t) => <line key={'b' + t} x1={t * ppt + 0.5} x2={t * ppt + 0.5} y1={0} y2={H} stroke="#2c3338" />)}
      {gl.bars.map((b) => <line key={'l' + b.bar} x1={b.tick * ppt + 0.5} x2={b.tick * ppt + 0.5} y1={0} y2={H} stroke={b.sig ? '#5a4c8c' : '#20262a'} />)}
    </svg>
  ) : null;
  void meterSegments;

  const tools: { t: Tool; icon: React.ReactElement; title: string }[] = [
    { t: 'draw', icon: Icon.pencil, title: 'Lápiz (P): clic coloca el clip elegido, arrastrar mueve · clic der. borra' },
    { t: 'paint', icon: Icon.brush, title: 'Pincel (B): arrastrar para pintar clips seguidos' },
    { t: 'select', icon: Icon.select, title: 'Selección (E): arrastrar para seleccionar · también Ctrl+arrastrar' },
    { t: 'slice', icon: Icon.slice, title: 'Cortar (C): clic sobre un clip para dividirlo' },
    { t: 'erase', icon: Icon.erase, title: 'Borrar (D): clic elimina clips' },
    { t: 'mute', icon: Icon.mute, title: 'Silenciar (T): clic silencia/activa clips' },
  ];

  const autoList = p.automations;
  const audioList = p.samples.filter((s) => getSample(s.id) && p.clips.some((c) => c.sampleId === s.id) || (source?.kind === 'audio' && source.id === s.id));

  return (
    <Window id="playlist" title={<>Playlist · Arrangement <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {p.name}</span></>} icon={Icon.playlist} minW={520} minH={200}>
      <div className="toolbar">
        {tools.map((x) => <IBtn key={x.t} icon={x.icon} on={tool === x.t} title={x.title} onClick={() => setState({ plTool: x.t })} />)}
        <div className="sep" />
        <span style={{ display: 'flex', width: 14, color: '#9aa5ad' }}>{Icon.magnet}</span>
        <select className="sel" value={snapKey} onChange={(e) => setState({ plSnap: e.target.value })} onMouseEnter={() => hint('Snap del Playlist')}>
          {SNAP_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <div className="sep" />
        <IBtn icon={Icon.zoomOut} title="Alejar (Ctrl+rueda)" onClick={() => setPpb((v) => Math.max(12, v / 1.3))} />
        <IBtn icon={Icon.zoomIn} title="Acercar (Ctrl+rueda)" onClick={() => setPpb((v) => Math.min(600, v * 1.3))} />
        <IBtn icon={Icon.loop} on={p.loop.enabled} title="Bucle de sección (arrastra en la regla para definirlo)" onClick={() => mutate('Bucle', (d) => { d.loop.enabled = !d.loop.enabled; })} />
        <IBtn icon={<span style={{ fontSize: 9 }}>BPM</span>} on={showTempo} title="Mostrar/ocultar la pista de tempo (mapa de tempo)" onClick={() => setShowTempo((v) => !v)} />
        <div className="sep" />
        <IBtn icon={<span style={{ fontSize: 9 }}>DUP</span>} title="Duplicar selección (Ctrl+B)" onClick={duplicateSelectedClips} />
        <IBtn icon={<span style={{ fontSize: 9 }}>DEL</span>} title="Eliminar selección (Supr)" onClick={deleteSelectedClips} />
        <span style={{ flex: 1 }} />
        <span className="lbl">{selClips.length ? `${selClips.length} sel. · ` : ''}{hasSigs ? tickToBBS(p, Math.max(0, songLength(p) - 1)).bar + 1 : Math.ceil(songLength(p) / bar)} compases</span>
      </div>
      <div className="editor" style={{ gridTemplateColumns: `${PICKER_W}px ${HEAD_W}px 1fr`, gridTemplateRows: showTempo ? `${RULER_H}px ${TEMPO_H}px 1fr` : `${RULER_H}px 1fr` }}>
        {/* selector de clips */}
        <div className="picker" style={{ gridRow: showTempo ? '1 / 4' : '1 / 3' }}>
          <div className="phead">PATTERNS</div>
          {p.patterns.map((pt) => (
            <div key={pt.id} className={`pitem ${source?.kind === 'pattern' && source.id === pt.id ? 'sel' : ''}`}
              onClick={() => { setState({ clipSource: { kind: 'pattern', id: pt.id } }); selectPattern(pt.id); }}
              onDoubleClick={() => { addPatternToPlaylist(pt.id, snapFloor(engine.getPosition(), bar), 0); }}
              onContextMenu={(e) => { e.preventDefault(); showMenu(e, cmd.patternMenu(pt.id)); }}
              onMouseEnter={() => hint(`${pt.name} · clic: elegir para colocar con el lápiz · doble clic: añadir en el cabezal · clic der.: renombrar, clonar, eliminar`)}>
              <span className="sw" style={{ background: pt.color }} />{pt.name}
            </div>
          ))}
          {audioList.length > 0 && <div className="phead">AUDIO CLIPS</div>}
          {audioList.map((s) => (
            <div key={s.id} className={`pitem ${source?.kind === 'audio' && source.id === s.id ? 'sel' : ''}`} onClick={() => setState({ clipSource: { kind: 'audio', id: s.id } })}>
              <span className="sw" style={{ background: '#6e9fc7' }} />{getSample(s.id)?.name}
            </div>
          ))}
          {autoList.length > 0 && <div className="phead">AUTOMATION</div>}
          {autoList.map((a) => (
            <div key={a.id} className={`pitem ${source?.kind === 'automation' && source.id === a.id ? 'sel' : ''}`} onClick={() => setState({ clipSource: { kind: 'automation', id: a.id } })} onDoubleClick={() => openPlugin(`auto:${a.id}`)}>
              <span className="sw" style={{ background: a.color }} />{a.name}
            </div>
          ))}
        </div>
        {/* esquina */}
        <div style={{ background: '#353c42', borderBottom: '1px solid #1a1f22', borderRight: '1px solid #1a1f22', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
          <IBtn icon={Icon.minus} title="Pistas más bajas (Alt+rueda)" onClick={() => setTrackH((h) => Math.max(22, h - 6))} />
          <IBtn icon={Icon.plus} title="Pistas más altas (Alt+rueda)" onClick={() => setTrackH((h) => Math.min(120, h + 6))} />
        </div>
        {/* regla */}
        <div className="ruler" ref={rulerRef} onPointerDown={onRulerDown} onContextMenu={rulerMenu}
          onMouseEnter={() => hint('Regla · clic: mover cabezal · arrastrar: definir bucle de sección · clic der.: marcadores')}>
          <div style={{ position: 'relative', width: W, height: '100%' }}>
            {rulerMarks}
            <div className={`loopreg ${p.loop.enabled ? '' : 'off'}`} style={{ left: p.loop.start * ppt, width: (p.loop.end - p.loop.start) * ppt }}
              onDoubleClick={(e) => { e.stopPropagation(); mutate('Bucle', (d) => { d.loop.enabled = !d.loop.enabled; }); }} />
            {p.markers.map((m) => (
              <div key={m.id} className="marker" style={{ left: m.tick * ppt }} onPointerDown={(e) => { e.stopPropagation(); if (e.button === 0) engine.setPosition(m.tick); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); showMenu(e, [
                  { label: 'Renombrar…', action: async () => { const n = await askText('Nombre de la sección', m.name); if (n) mutate('Renombrar marcador', (d) => { d.markers.find((x) => x.id === m.id)!.name = n; }); } },
                  { label: 'Bucle hasta el siguiente marcador', action: () => { const nx = p.markers.find((x) => x.tick > m.tick); mutate('Bucle', (d) => { d.loop = { enabled: true, start: m.tick, end: nx ? nx.tick : songLength(p) }; }); } },
                  { label: 'Eliminar marcador', action: () => mutate('Eliminar marcador', (d) => { d.markers = d.markers.filter((x) => x.id !== m.id); }) },
                ]); }}>{m.name}</div>
            ))}
            <div className="phmark" ref={phRulerRef} />
          </div>
        </div>
        {showTempo && <>
          <div className="tempo-head" onMouseEnter={() => hint('Pista de tempo · clic: añadir cambio · arrastrar puntos · clic der. en un punto: rampa / instantáneo / borrar')}>
            <span>Tempo</span><span className="lbl">{p.tempo.length ? `${p.tempo.length} cambio(s)` : 'constante'}</span>
          </div>
          <div ref={tempoRef} style={{ overflow: 'hidden', position: 'relative', borderBottom: '1px solid #1a1f22' }}>
            <TempoLane p={p} ppt={ppt} width={W} height={TEMPO_H - 1} snap={(t) => snapRound(t, grid)} />
          </div>
        </>}
        {/* cabeceras */}
        <div ref={headsRef} style={{ overflow: 'hidden', background: '#30373c', borderRight: '1px solid #1a1f22' }}>
          <div style={{ height: H + 20 }}>
            {p.tracks.map((tr, i) => (
              <div key={i} style={{ height: trackH }} className="pl-track-head" onContextMenu={(e) => trackMenu(e, i)}
                onDoubleClick={async () => { const n = await askText('Nombre de la pista', tr.name); if (n) mutate('Renombrar pista', (d) => { d.tracks[i].name = n; }); }}>
                <span style={{ width: 4, alignSelf: 'stretch', background: tr.color, margin: '3px 0' }} />
                <span className="tname">{tr.name}</span>
                <span className={`led`} style={{ width: 10, height: 10, borderRadius: '50%', flex: 'none', background: tr.mute ? '#3b4a2c' : '#9be04a', boxShadow: tr.mute ? 'none' : '0 0 4px #9be04a', cursor: 'pointer' }}
                  title="Mute de pista" onClick={() => mutate('Mute pista', (d) => { d.tracks[i].mute = !d.tracks[i].mute; })} />
              </div>
            ))}
          </div>
        </div>
        {/* rejilla */}
        <div className="grid-scroll" ref={scrollRef} onScroll={onScroll} onContextMenu={(e) => e.preventDefault()}
          onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          <div className="grid-canvas" ref={contentRef} style={{ width: W, height: H }} onPointerDown={onGridDown}>
            <div className="grid-bg" style={bgStyle} />
            {meterGrid}
            {p.loop.enabled && <div style={{ position: 'absolute', top: 0, bottom: 0, left: p.loop.start * ppt, width: (p.loop.end - p.loop.start) * ppt, background: 'rgba(242,153,74,.06)', pointerEvents: 'none' }} />}
            {p.clips.map((c) => {
              const x = c.start * ppt, w = Math.max(4, c.length * ppt), y = c.track * trackH + 1, h = trackH - 2;
              const col = clipColor(c, p);
              return (
                <div key={c.id} className={`clip ${selClips.includes(c.id) ? 'sel' : ''} ${c.muted || p.tracks[c.track]?.mute ? 'muted' : ''}`}
                  style={{ left: x, top: y, width: w, height: h, background: col }}
                  onPointerDown={(e) => onClipDown(e, c, 'body')}
                  onDoubleClick={() => { if (c.kind === 'pattern') { selectPattern(c.patternId!); openWindow('channelRack'); } else if (c.kind === 'automation') openPlugin(`auto:${c.autoId}`); else engine.previewSample(c.sampleId!); }}
                  onMouseEnter={() => hint(`${clipName(c, p)} · arrastrar: mover · bordes: longitud · Shift+Ctrl+arrastrar: duplicar · clic der.: borrar · clic der. en el título: menú`)}>
                  <div className="ctitle" onPointerDown={(e) => onClipDown(e, c, 'title')}>{c.kind === 'audio' ? '♪ ' : c.kind === 'automation' ? '⌁ ' : ''}{clipName(c, p)}{c.stretch ? <span className="stbadge">{c.stretch.mode === 'stretch' ? '⇔' : '≈'} {Math.round((effectiveStretch(c, p)?.ratio ?? 1) * 100)}%{c.stretch.pitch ? ` ${c.stretch.pitch > 0 ? '+' : ''}${c.stretch.pitch}st` : ''}</span> : null}</div>
                  <div className="cbody"><ClipCanvas clip={c} p={p} w={w} h={h - 13} /></div>
                  <div className="rz l" onPointerDown={(e) => onClipDown(e, c, 'l')} />
                  <div className="rz r" onPointerDown={(e) => onClipDown(e, c, 'r')} />
                </div>
              );
            })}
            {lasso && <div className="lasso" style={{ left: Math.min(lasso.x0, lasso.x1), top: Math.min(lasso.y0, lasso.y1), width: Math.abs(lasso.x1 - lasso.x0), height: Math.abs(lasso.y1 - lasso.y0) }} />}
            <div className="playhead" ref={phRef} style={{ left: 0 }} />
          </div>
        </div>
      </div>
    </Window>
  );
}

void PPQ;
