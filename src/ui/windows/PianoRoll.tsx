import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, getState, setState, mutate, mutateSilent, checkpoint, hint, currentPattern, type Tool } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { IBtn, startDrag } from '../components/Controls';
import { STEP_TICKS, barTicks, beatTicks, type Note } from '../../state/types';
import { SNAP_OPTIONS, snapTicks, snapFloor, snapRound } from '../snap';
import { patternLength, bendAt } from '../../audio/sequence';
import { engine } from '../../audio/engine';
import { useTicker } from '../ticker';
import { patternPlayPos } from './ChannelRack';
import { NOTE_NAMES, SCALES, isBlackKey, noteName, uid } from '../../util/misc';
import { showMenu } from '../dialog';

const KEYS_W = 64;
const RULER_H = 22;
const VEL_H = 70;

export const CHORDS: Record<string, number[]> = {
  'Nota simple': [0], 'Mayor': [0, 4, 7], 'Menor': [0, 3, 7], 'Maj7': [0, 4, 7, 11], 'Min7': [0, 3, 7, 10], 'Dom7': [0, 4, 7, 10],
  'Sus2': [0, 2, 7], 'Sus4': [0, 5, 7], 'Dim': [0, 3, 6], 'Aum': [0, 4, 8], 'Power': [0, 7, 12], 'Octava': [0, 12],
};

let clipboard: Note[] = [];
let lastLen = STEP_TICKS * 2;

// ---------- comandos (también desde atajos globales) ----------
function chId() { return getState().pianoChannel; }
function editNotes(label: string, fn: (notes: Note[], sel: Set<string>) => Note[] | void) {
  const id = chId(); if (!id) return;
  const sel = new Set(getState().selNotes);
  mutate(label, (d) => { const pt = currentPattern(d); const arr = pt.notes[id] ?? []; const r = fn(arr, sel); pt.notes[id] = r ?? arr; });
}
export const prCmd = {
  selectAll() { const id = chId(); if (!id) return; setState({ selNotes: (currentPattern().notes[id] ?? []).map((n) => n.id) }); },
  deselect() { setState({ selNotes: [] }); },
  delete() { editNotes('Eliminar notas', (a, s) => a.filter((n) => !s.has(n.id))); setState({ selNotes: [] }); },
  copy() { const id = chId(); if (!id) return; const sel = new Set(getState().selNotes); clipboard = (currentPattern().notes[id] ?? []).filter((n) => sel.has(n.id)).map((n) => ({ ...n })); hint(`${clipboard.length} nota(s) copiadas`); },
  cut() { prCmd.copy(); prCmd.delete(); },
  paste() {
    if (!clipboard.length) return;
    const p = getState().project; const pat = currentPattern(p);
    const minS = Math.min(...clipboard.map((n) => n.start));
    const pos = engine.playing ? 0 : engine.getPosition();
    const at = snapFloor(getState().mode === 'pattern' ? pos % patternLength(p, pat) : 0, beatTicks(p));
    const ids: string[] = [];
    editNotes('Pegar notas', (a) => { for (const n of clipboard) { const id = uid('n'); ids.push(id); a.push({ ...n, id, start: n.start - minS + at }); } });
    setState({ selNotes: ids });
  },
  duplicate() {
    const id = chId(); if (!id) return;
    const sel = new Set(getState().selNotes);
    const all = currentPattern().notes[id] ?? [];
    const src = sel.size ? all.filter((n) => sel.has(n.id)) : all;
    if (!src.length) return;
    const p = getState().project;
    const a = Math.min(...src.map((n) => n.start)), b = Math.max(...src.map((n) => n.start + n.len));
    const span = Math.ceil((b - a) / beatTicks(p)) * beatTicks(p);
    const ids: string[] = [];
    editNotes('Duplicar notas', (arr) => { for (const n of src) { const nid = uid('n'); ids.push(nid); arr.push({ ...n, id: nid, start: n.start + span }); } });
    setState({ selNotes: ids });
  },
  transpose(semi: number) { editNotes('Transponer', (a, s) => { for (const n of a) if (!s.size || s.has(n.id)) n.key = Math.max(0, Math.min(127, n.key + semi)); }); },
  nudge(dir: number) { const g = snapTicks(getState().prSnap, getState().project); editNotes('Mover notas', (a, s) => { for (const n of a) if (!s.size || s.has(n.id)) n.start = Math.max(0, n.start + dir * g); }); },
  quantize(lengthToo = false) {
    const g = snapTicks(getState().prSnap, getState().project);
    editNotes('Cuantizar', (a, s) => { for (const n of a) if (!s.size || s.has(n.id)) { n.start = snapRound(n.start, g); if (lengthToo) n.len = Math.max(g, snapRound(n.len, g)); } });
    hint('Notas cuantizadas a ' + (SNAP_OPTIONS.find((o) => o.key === getState().prSnap)?.label ?? ''));
  },
  legato() {
    editNotes('Legato', (a, s) => {
      const list = a.filter((n) => !s.size || s.has(n.id)).sort((x, y) => x.start - y.start);
      for (const n of list) { const nx = list.find((m) => m.start > n.start); if (nx) n.len = nx.start - n.start; }
    });
  },
  randomizeVel() { editNotes('Humanizar velocidad', (a, s) => { for (const n of a) if (!s.size || s.has(n.id)) n.vel = Math.max(0.1, Math.min(1, n.vel + (Math.random() - 0.5) * 0.25)); }); },
};

function makeRowsBg(kh: number, scaleRoot: number, scale: number[]) {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 128 * kh;
  const g = c.getContext('2d')!;
  for (let k = 127; k >= 0; k--) {
    const y = (127 - k) * kh;
    const inScale = scale.includes(((k - scaleRoot) % 12 + 12) % 12);
    const black = isBlackKey(k);
    g.fillStyle = black ? '#2c3237' : '#353c42';
    if (scale.length < 12) g.fillStyle = inScale ? (black ? '#38403f' : '#3d4846') : '#2a2f33';
    g.fillRect(0, y, 4, kh);
    g.fillStyle = k % 12 === 0 ? '#1a1e21' : '#2a3035';
    g.fillRect(0, y + kh - 1, 4, 1);
  }
  return c.toDataURL();
}

export function PianoRoll() {
  const p = useStore((s) => s.project);
  const chIdSel = useStore((s) => s.pianoChannel);
  const tool = useStore((s) => s.prTool);
  const snapKey = useStore((s) => s.prSnap);
  const selNotes = useStore((s) => s.selNotes);
  const scaleRoot = useStore((s) => s.scaleRoot);
  const scaleName = useStore((s) => s.scaleName);
  const [ppb, setPpb] = useState(220);
  const [kh, setKh] = useState(14);
  const [chord, setChord] = useState('Nota simple');
  const [ghosts, setGhosts] = useState(true);
  const [lasso, setLasso] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [downKeys, setDownKeys] = useState<Set<number>>(new Set());
  // carril inferior: velocity o pitch bend del patrón (como los eventos del Piano Roll de un DAW)
  const [lane, setLane] = useState<'vel' | 'bend'>(() => (localStorage.getItem('pulsar.pr.lane') === 'bend' ? 'bend' : 'vel'));
  useEffect(() => { localStorage.setItem('pulsar.pr.lane', lane); }, [lane]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const velRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const phRef = useRef<HTMLDivElement>(null);

  const ch = p.channels.find((c) => c.id === chIdSel) ?? p.channels[0];
  const pat = currentPattern(p);
  const notes = (ch && pat.notes[ch.id]) || [];
  const bar = barTicks(p), beat = beatTicks(p);
  const ppt = ppb / bar;
  const grid = snapTicks(snapKey, p);
  const L = patternLength(p, pat);
  const viewTicks = Math.max(L, bar * 4) + bar * 4;
  const W = viewTicks * ppt, H = 128 * kh;
  const scale = SCALES[scaleName] ?? SCALES['Cromática'];
  const rowsBg = useMemo(() => makeRowsBg(kh, scaleRoot, scale), [kh, scaleRoot, scaleName]);

  useEffect(() => { if (!getState().pianoChannel && p.channels[0]) setState({ pianoChannel: p.channels[0].id }); }, [p.channels]);
  // al abrir: centrar la vista en las notas existentes (o en C5)
  const isOpen = useStore((s) => s.windows.pianoRoll?.open);
  useEffect(() => {
    if (!isOpen) return;
    requestAnimationFrame(() => {
      const s = scrollRef.current; if (!s) return;
      const ks = notes.map((n) => n.key);
      const center = ks.length ? (Math.max(...ks) + Math.min(...ks)) / 2 : 66;
      s.scrollTop = Math.max(0, (127 - center) * kh - s.clientHeight / 2);
    });
  }, [isOpen, chIdSel]);

  const onScroll = () => {
    const s = scrollRef.current!;
    if (keysRef.current) keysRef.current.scrollTop = s.scrollTop;
    if (rulerRef.current) rulerRef.current.scrollLeft = s.scrollLeft;
    if (velRef.current) velRef.current.scrollLeft = s.scrollLeft;
  };

  useTicker((tick, playing) => {
    const pos = playing ? patternPlayPos(tick) : (getState().mode === 'pattern' ? tick : -1);
    if (phRef.current) { phRef.current.style.display = pos >= 0 ? 'block' : 'none'; phRef.current.style.transform = `translateX(${pos * ppt}px)`; }
    const s = scrollRef.current;
    if (playing && pos >= 0 && s && getState().prefs.followPlayhead) { const x = pos * ppt; if (x > s.scrollLeft + s.clientWidth - 30 || x < s.scrollLeft) s.scrollLeft = Math.max(0, x - 30); }
  }, [ppt]);

  useEffect(() => {
    const el = scrollRef.current; if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect(); const mx = e.clientX - r.left; const tAt = (el.scrollLeft + mx) / ppt;
        const np = Math.max(40, Math.min(2400, ppb * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
        setPpb(np); requestAnimationFrame(() => { el.scrollLeft = tAt * (np / bar) - mx; });
      } else if (e.altKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect(); const my = e.clientY - r.top; const kAt = (el.scrollTop + my) / kh;
        const nk = Math.max(6, Math.min(32, kh + (e.deltaY < 0 ? 2 : -2)));
        setKh(nk); requestAnimationFrame(() => { el.scrollTop = kAt * nk - my; });
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [ppb, ppt, kh, bar]);

  const posFromEvent = (e: { clientX: number; clientY: number }) => {
    const r = contentRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return { x, y, tick: Math.max(0, x / ppt), key: Math.max(0, Math.min(127, 127 - Math.floor(y / kh))) };
  };

  const preview = (key: number, vel = 0.8) => {
    if (!ch) return;
    const stop = engine.previewNote(ch.id, key, vel);
    setDownKeys((s) => new Set(s).add(key));
    setTimeout(() => { stop(); setDownKeys((s) => { const n = new Set(s); n.delete(key); return n; }); }, 220);
  };

  const setNotes = (fn: (arr: Note[]) => void) => mutateSilent((d) => { const pt = currentPattern(d); const arr = (pt.notes[ch.id] ??= []); fn(arr); });

  const snapKeyToScale = (k: number) => {
    if (scale.length === 12) return k;
    for (let d = 0; d < 12; d++) { for (const s of [k - d, k + d]) if (scale.includes(((s - scaleRoot) % 12 + 12) % 12)) return s; }
    return k;
  };

  const onGridDown = (e: React.PointerEvent) => {
    if (!ch) return;
    if ((e.target as HTMLElement).closest('.note')) return;
    const pos = posFromEvent(e);
    if (e.button === 2) {
      checkpoint('Borrar notas');
      const del = (ev: { clientX: number; clientY: number }) => { const q = posFromEvent(ev); setNotes((arr) => { const i = arr.findIndex((n) => n.key === q.key && q.tick >= n.start && q.tick < n.start + n.len); if (i >= 0) arr.splice(i, 1); }); };
      del(e); startDrag(e, (_a, _b, ev) => del(ev));
      return;
    }
    if (e.button !== 0) return;
    if (tool === 'select' || e.ctrlKey) {
      const base = e.shiftKey ? getState().selNotes : [];
      setLasso({ x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y });
      startDrag(e, (_dx, _dy, ev) => {
        const q = posFromEvent(ev);
        setLasso({ x0: pos.x, y0: pos.y, x1: q.x, y1: q.y });
        const t0 = Math.min(pos.tick, q.tick), t1 = Math.max(pos.tick, q.tick), k0 = Math.min(pos.key, q.key), k1 = Math.max(pos.key, q.key);
        const all = currentPattern().notes[ch.id] ?? [];
        setState({ selNotes: [...new Set([...base, ...all.filter((n) => n.key >= k0 && n.key <= k1 && n.start < t1 && n.start + n.len > t0).map((n) => n.id)])] });
      }, () => setLasso(null));
      return;
    }
    if (tool === 'erase' || tool === 'slice') return;
    if (tool === 'draw' || tool === 'paint') {
      checkpoint('Añadir nota');
      const key = snapKeyToScale(pos.key);
      const start = snapFloor(pos.tick, grid);
      const intervals = CHORDS[chord] ?? [0];
      const ids = intervals.map(() => uid('n'));
      setNotes((arr) => intervals.forEach((iv, i) => arr.push({ id: ids[i], key: Math.min(127, key + iv), start, len: lastLen, vel: 0.78 })));
      intervals.forEach((iv) => preview(key + iv));
      setState({ selNotes: [] });
      if (tool === 'paint') {
        let next = start + lastLen;
        startDrag(e, (_dx, _dy, ev) => {
          const q = posFromEvent(ev);
          while (q.tick >= next) { const st = next; setNotes((arr) => intervals.forEach((iv) => arr.push({ id: uid('n'), key: Math.min(127, key + iv), start: st, len: lastLen, vel: 0.78 }))); next += lastLen; }
        });
      } else {
        let lastKey = key;
        startDrag(e, (_dx, _dy, ev) => {
          const q = posFromEvent(ev);
          const nk = snapKeyToScale(q.key), ns = Math.max(0, snapFloor(q.tick, grid));
          if (nk !== lastKey) { preview(nk); lastKey = nk; }
          setNotes((arr) => ids.forEach((id, i) => { const n = arr.find((x) => x.id === id); if (n) { n.key = Math.min(127, nk + intervals[i]); n.start = ns; } }));
        });
      }
    }
  };

  const onNoteDown = (e: React.PointerEvent, n: Note, part: 'body' | 'r') => {
    e.stopPropagation();
    if (e.button === 2) { e.preventDefault(); checkpoint('Eliminar nota'); setNotes((arr) => { const i = arr.findIndex((x) => x.id === n.id); if (i >= 0) arr.splice(i, 1); }); return; }
    if (e.button !== 0) return;
    const pos = posFromEvent(e);
    if (tool === 'erase') { checkpoint('Eliminar nota'); setNotes((arr) => { const i = arr.findIndex((x) => x.id === n.id); if (i >= 0) arr.splice(i, 1); }); return; }
    if (tool === 'slice') {
      const at = snapRound(pos.tick, grid);
      if (at <= n.start || at >= n.start + n.len) return;
      checkpoint('Cortar nota');
      setNotes((arr) => { const x = arr.find((k) => k.id === n.id)!; const end = x.start + x.len; x.len = at - x.start; arr.push({ ...x, id: uid('n'), start: at, len: end - at }); });
      return;
    }
    let sel = getState().selNotes;
    if (e.shiftKey && !e.altKey) sel = sel.includes(n.id) ? sel.filter((x) => x !== n.id) : [...sel, n.id];
    else if (!sel.includes(n.id)) sel = [n.id];
    setState({ selNotes: sel });
    const moving = sel.includes(n.id) ? sel : [n.id];
    const orig = (currentPattern().notes[ch.id] ?? []).filter((x) => moving.includes(x.id)).map((x) => ({ ...x }));
    if (part === 'r') {
      checkpoint('Cambiar duración');
      startDrag(e, (dx, _dy, ev) => {
        const dt = dx / ppt;
        setNotes((arr) => { for (const o of orig) { const x = arr.find((k) => k.id === o.id); if (x) { x.len = Math.max(ev.altKey ? 1 : grid, snapRound(o.start + o.len + dt, ev.altKey ? 1 : grid) - o.start); lastLen = x.len; } } });
      });
      return;
    }
    const dup = e.shiftKey && (e.altKey || e.ctrlKey);
    checkpoint(dup ? 'Duplicar notas' : 'Mover notas');
    let ids = orig.map((o) => o.id);
    if (dup) { const nids = orig.map(() => uid('n')); setNotes((arr) => orig.forEach((o, i) => arr.push({ ...o, id: nids[i] }))); ids = nids; setState({ selNotes: nids }); }
    lastLen = n.len;
    preview(n.key, n.vel);
    let lastDk = 0;
    startDrag(e, (_dx, _dy, ev) => {
      const q = posFromEvent(ev);
      const dt = snapRound(n.start + (q.tick - pos.tick), ev.altKey ? 1 : grid) - n.start;
      const dk = q.key - pos.key;
      const minS = Math.min(...orig.map((o) => o.start));
      const dtc = Math.max(-minS, dt);
      if (dk !== lastDk) { preview(n.key + dk, n.vel); lastDk = dk; }
      setNotes((arr) => orig.forEach((o, i) => { const x = arr.find((k) => k.id === ids[i]); if (x) { x.start = o.start + dtc; x.key = Math.max(0, Math.min(127, o.key + dk)); } }));
    });
  };

  // ---------- carril de pitch bend del patrón ----------
  const bendPts = (ch && pat.bend?.[ch.id]) || [];
  const bendRange = ch?.bendRange ?? 2;
  const editBend = (label: string, f: (pts: { t: number; v: number }[]) => void, silent = false) => {
    if (!ch) return;
    const fn = (d: typeof p) => {
      const pt = d.patterns.find((x) => x.id === d.currentPattern)!;
      pt.bend ??= {};
      const arr = (pt.bend[ch.id] ??= []);
      f(arr);
      arr.sort((a, b) => a.t - b.t);
      if (!arr.length) delete pt.bend[ch.id];
    };
    if (silent) mutateSilent(fn); else mutate(label, fn);
  };
  const onBendDown = (e: React.PointerEvent) => {
    if (!ch) return;
    e.preventDefault();
    const r = velRef.current!.getBoundingClientRect();
    const erase = e.button === 2;
    const at = (ev: { clientX: number; clientY: number }) => ({
      t: Math.max(0, snapRound((ev.clientX - r.left + velRef.current!.scrollLeft) / ppt, grid)),
      v: Math.max(-1, Math.min(1, Math.round((1 - (2 * (ev.clientY - r.top)) / VEL_H) * 100) / 100)),
    });
    let prev: { t: number; v: number } | null = null;
    const apply = (ev: { clientX: number; clientY: number }) => {
      const q = at(ev); if (Math.abs(q.v) < 0.03) q.v = 0;
      // del punto anterior del arrastre a este: un punto por cada división de la rejilla (rellena los saltos)
      const p0 = prev ?? q, a = Math.min(p0.t, q.t), b = Math.max(p0.t, q.t);
      editBend('', (pts) => {
        for (let i = pts.length - 1; i >= 0; i--) if (pts[i].t >= a && pts[i].t <= b) pts.splice(i, 1);
        if (!erase) for (let t = a; t <= b; t += grid) pts.push({ t, v: b === a ? q.v : Math.round((p0.v + ((q.v - p0.v) * (t - p0.t)) / (q.t - p0.t)) * 100) / 100 });
      }, true);
      prev = q;
      hint(erase ? 'Pitch bend: puntos borrados' : `Pitch bend: ${q.v >= 0 ? '+' : ''}${(q.v * bendRange).toFixed(2)} semitonos`);
    };
    checkpoint(erase ? 'Borrar pitch bend' : 'Pitch bend');
    apply(e);
    startDrag(e, (_a, _b, ev) => apply(ev));
  };

  const onVelDown = (e: React.PointerEvent) => {
    if (!ch) return;
    const r = velRef.current!.getBoundingClientRect();
    const apply = (ev: { clientX: number; clientY: number }) => {
      const t = (ev.clientX - r.left + velRef.current!.scrollLeft) / ppt;
      const v = Math.max(0.02, Math.min(1, 1 - (ev.clientY - r.top) / VEL_H));
      const sel = new Set(getState().selNotes);
      const tol = Math.max(4, 6 / ppt);
      setNotes((arr) => {
        // notas bajo el cursor (si hay selección, sólo las seleccionadas)
        for (const n of arr) if (Math.abs(n.start - t) <= tol && (!sel.size || sel.has(n.id))) n.vel = v;
      });
      hint(`Velocidad: ${Math.round(v * 100)}%`);
    };
    checkpoint('Velocidad');
    apply(e);
    startDrag(e, (_a, _b, ev) => apply(ev));
  };

  const prMenu = (e: React.MouseEvent) => showMenu(e, [
    { label: 'Seleccionar todo', shortcut: 'Ctrl+A', action: prCmd.selectAll },
    { label: 'Copiar', shortcut: 'Ctrl+C', action: prCmd.copy },
    { label: 'Cortar', shortcut: 'Ctrl+X', action: prCmd.cut },
    { label: 'Pegar', shortcut: 'Ctrl+V', action: prCmd.paste },
    { label: 'Duplicar', shortcut: 'Ctrl+B', action: prCmd.duplicate },
    { label: 'Eliminar', shortcut: 'Supr', action: prCmd.delete },
    { separator: true },
    { label: 'Cuantizar inicio', shortcut: 'Ctrl+Q', action: () => prCmd.quantize(false) },
    { label: 'Cuantizar inicio y duración', action: () => prCmd.quantize(true) },
    { label: 'Legato', action: prCmd.legato },
    { label: 'Humanizar velocidades', action: prCmd.randomizeVel },
    { label: 'Transponer +1 octava', shortcut: 'Ctrl+↑', action: () => prCmd.transpose(12) },
    { label: 'Transponer -1 octava', shortcut: 'Ctrl+↓', action: () => prCmd.transpose(-12) },
  ]);

  const tools: { t: Tool; icon: React.ReactElement; title: string }[] = [
    { t: 'draw', icon: Icon.pencil, title: 'Lápiz (P): clic crea nota · arrastrar mueve · borde derecho: duración · clic der.: borra' },
    { t: 'paint', icon: Icon.brush, title: 'Pincel (B): arrastrar para pintar notas' },
    { t: 'select', icon: Icon.select, title: 'Selección (E): arrastrar para seleccionar (o Ctrl+arrastrar)' },
    { t: 'slice', icon: Icon.slice, title: 'Cortar (C): clic sobre una nota para dividirla' },
    { t: 'erase', icon: Icon.erase, title: 'Borrar (D)' },
  ];

  const beatPx = beat * ppt, stepPx = STEP_TICKS * ppt;
  const bg = {
    width: W, height: H,
    backgroundImage: [
      `repeating-linear-gradient(to right, #15191c 0, #15191c 1px, transparent 1px, transparent ${ppb}px)`,
      `repeating-linear-gradient(to right, #22282c 0, #22282c 1px, transparent 1px, transparent ${beatPx}px)`,
      stepPx > 8 ? `repeating-linear-gradient(to right, rgba(0,0,0,.18) 0, rgba(0,0,0,.18) 1px, transparent 1px, transparent ${stepPx}px)` : 'none',
      `url(${rowsBg})`,
    ].join(','),
    backgroundRepeat: 'repeat, repeat, repeat, repeat-x',
  };
  const keyEls = [];
  for (let k = 127; k >= 0; k--) {
    const black = isBlackKey(k);
    keyEls.push(
      <div key={k} className={`key ${black ? 'black' : ''} ${downKeys.has(k) ? 'down' : ''}`} style={{ top: (127 - k) * kh, height: kh }}
        onPointerDown={(e) => { e.preventDefault(); preview(k); engine.recordNoteOn(k, 0.8); setTimeout(() => engine.recordNoteOff(k), 200); }}>
        {k % 12 === 0 || kh >= 16 ? noteName(k) : ''}
      </div>,
    );
  }
  const ghostNotes = ghosts ? p.channels.filter((c) => c.id !== ch?.id).flatMap((c) => (pat.notes[c.id] ?? []).map((n) => ({ n, c }))) : [];

  return (
    <Window id="pianoRoll" icon={Icon.piano} minW={480} minH={240}
      title={<>Piano roll · <span style={{ color: '#ffd2a4' }}>{ch?.name ?? '—'}</span> <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {pat.name}</span></>}>
      <div className="toolbar">
        <select className="sel" style={{ width: 110 }} value={ch?.id ?? ''} onChange={(e) => setState({ pianoChannel: e.target.value, selectedChannel: e.target.value, selNotes: [] })} title="Canal" onMouseEnter={() => hint('Canal que se edita')}>
          {p.channels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div className="sep" />
        {tools.map((x) => <IBtn key={x.t} icon={x.icon} on={tool === x.t} title={x.title} onClick={() => setState({ prTool: x.t })} />)}
        <div className="sep" />
        <span style={{ display: 'flex', width: 14, color: '#9aa5ad' }}>{Icon.magnet}</span>
        <select className="sel" value={snapKey} onChange={(e) => setState({ prSnap: e.target.value })} onMouseEnter={() => hint('Snap / división rítmica')}>
          {SNAP_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <select className="sel" value={chord} onChange={(e) => setChord(e.target.value)} onMouseEnter={() => hint('Sello de acordes: el lápiz crea el acorde elegido')} title="Acorde">
          {Object.keys(CHORDS).map((c) => <option key={c}>{c}</option>)}
        </select>
        <div className="sep" />
        <select className="sel" value={scaleRoot} onChange={(e) => setState({ scaleRoot: +e.target.value })} title="Tónica" onMouseEnter={() => hint('Tónica de la escala resaltada')}>
          {NOTE_NAMES.map((n, i) => <option key={i} value={i}>{n}</option>)}
        </select>
        <select className="sel" value={scaleName} onChange={(e) => setState({ scaleName: e.target.value })} title="Escala" onMouseEnter={() => hint('Escala: resalta las notas y ajusta el lápiz a ella')}>
          {Object.keys(SCALES).map((s) => <option key={s}>{s}</option>)}
        </select>
        <div className="sep" />
        <IBtn icon={Icon.quant} title="Cuantizar (Ctrl+Q)" onClick={() => prCmd.quantize(false)} />
        <IBtn icon={<span style={{ fontSize: 9 }}>GH</span>} on={ghosts} title="Notas fantasma de otros canales" onClick={() => setGhosts(!ghosts)} />
        <IBtn icon={Icon.zoomOut} title="Alejar (Ctrl+rueda)" onClick={() => setPpb((v) => Math.max(40, v / 1.3))} />
        <IBtn icon={Icon.zoomIn} title="Acercar (Ctrl+rueda)" onClick={() => setPpb((v) => Math.min(2400, v * 1.3))} />
        <IBtn icon={Icon.minus} title="Teclas más bajas (Alt+rueda)" onClick={() => setKh((v) => Math.max(6, v - 2))} />
        <IBtn icon={Icon.plus} title="Teclas más altas (Alt+rueda)" onClick={() => setKh((v) => Math.min(32, v + 2))} />
        <span style={{ flex: 1 }} />
        <span className="lbl">{notes.length} notas{selNotes.length ? ` · ${selNotes.length} sel.` : ''}</span>
      </div>
      <div className="editor" style={{ gridTemplateColumns: `${KEYS_W}px 1fr`, gridTemplateRows: `${RULER_H}px 1fr ${VEL_H}px` }}>
        <div style={{ background: '#353c42', borderBottom: '1px solid #1a1f22' }} />
        <div className="ruler" ref={rulerRef} onPointerDown={(e) => {
          const r = rulerRef.current!.getBoundingClientRect();
          const t = snapFloor(Math.max(0, (e.clientX - r.left + rulerRef.current!.scrollLeft) / ppt), grid);
          setState({ mode: 'pattern' }); engine.setPosition(t);
        }} onMouseEnter={() => hint('Clic: reproducir el patrón desde aquí')}>
          <div style={{ position: 'relative', width: W, height: '100%' }}>
            {Array.from({ length: Math.ceil(viewTicks / bar) }, (_, b) => <div key={b} className="bar" style={{ left: b * ppb }}>{b + 1}</div>)}
            <div style={{ position: 'absolute', left: L * ppt, top: 0, bottom: 0, width: 2, background: '#f2994a' }} title="Fin del patrón" />
          </div>
        </div>
        <div className="keys" ref={keysRef} style={{ overflow: 'hidden' }}><div style={{ position: 'relative', height: H + 20 }}>{keyEls}</div></div>
        <div className="grid-scroll" ref={scrollRef} onScroll={onScroll} onContextMenu={(e) => { e.preventDefault(); }}>
          <div className="grid-canvas" ref={contentRef} style={{ width: W, height: H }} onPointerDown={onGridDown}
            onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('.note')) prMenu(e); }}>
            <div className="grid-bg" style={bg} />
            <div style={{ position: 'absolute', left: L * ppt, top: 0, bottom: 0, right: 0, background: 'rgba(0,0,0,.22)', pointerEvents: 'none' }} />
            {ghostNotes.map(({ n, c }) => <div key={'g' + n.id} style={{ position: 'absolute', left: n.start * ppt, top: (127 - n.key) * kh + 1, width: Math.max(2, n.len * ppt - 1), height: kh - 2, background: c.color, opacity: 0.18, borderRadius: 2, pointerEvents: 'none' }} />)}
            {ch && notes.map((n) => (
              <div key={n.id} className={`note ${selNotes.includes(n.id) ? 'sel' : ''}`}
                style={{ left: n.start * ppt, top: (127 - n.key) * kh, width: Math.max(4, n.len * ppt), height: kh, background: `color-mix(in srgb, ${ch.color} ${55 + n.vel * 45}%, #10161a)` }}
                onPointerDown={(e) => onNoteDown(e, n, 'body')}
                onMouseEnter={() => hint(`${noteName(n.key)} · vel ${Math.round(n.vel * 100)}% · ${(n.len / STEP_TICKS).toFixed(2)} steps`)}>
                {kh >= 11 && n.len * ppt > 22 ? noteName(n.key) : ''}
                <div className="rz" onPointerDown={(e) => onNoteDown(e, n, 'r')} />
              </div>
            ))}
            {lasso && <div className="lasso" style={{ left: Math.min(lasso.x0, lasso.x1), top: Math.min(lasso.y0, lasso.y1), width: Math.abs(lasso.x1 - lasso.x0), height: Math.abs(lasso.y1 - lasso.y0) }} />}
            <div className="playhead" ref={phRef} />
          </div>
        </div>
        <div style={{ background: '#2a3035', borderTop: '1px solid #14181a', fontSize: 9, color: '#8d989f', padding: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
          <select className="sel" data-testid="pr-lane" value={lane} onChange={(e) => setLane(e.target.value as 'vel' | 'bend')} style={{ fontSize: 9, width: '100%', padding: '0 2px' }}
            title="Carril inferior: velocity de las notas o pitch bend de este patrón">
            <option value="vel">VEL</option><option value="bend">BEND</option>
          </select>
          {lane === 'bend' && <>
            <span title="Rango del pitch bend del canal">±{bendRange} st</span>
            <button className="tbtn" style={{ fontSize: 9, padding: '0 3px' }} disabled={!bendPts.length} title="Quitar el pitch bend de este patrón (canal actual)"
              onClick={() => editBend('Quitar pitch bend', (pts) => { pts.length = 0; })}>Quitar</button>
          </>}
        </div>
        {lane === 'vel' ? (
          <div className="vel-lane" ref={velRef} onPointerDown={onVelDown} onMouseEnter={() => hint('Carril de velocidad: arrastra sobre las barras para cambiar la intensidad de las notas')}>
            <div style={{ position: 'relative', width: W, height: '100%' }}>
              {notes.map((n) => <div key={n.id} className={`vel-bar ${selNotes.includes(n.id) ? 'sel' : ''}`} style={{ left: n.start * ppt, height: n.vel * (VEL_H - 6), background: selNotes.includes(n.id) ? undefined : ch?.color }} />)}
            </div>
          </div>
        ) : (
          <div className="vel-lane" ref={velRef} data-testid="bend-lane" onPointerDown={onBendDown} onContextMenu={(e) => e.preventDefault()}
            onMouseEnter={() => hint('Pitch bend de este patrón: arrastra para dibujar (se ajusta a la rejilla; cerca del centro = 0) · clic derecho: borrar puntos. Solo suena en este patrón')}>
            <svg width={W} height={VEL_H} style={{ display: 'block' }}>
              <line x1={0} x2={W} y1={VEL_H / 2} y2={VEL_H / 2} stroke="#3b444b" strokeDasharray="3 3" />
              <rect x={L * ppt} y={0} width={Math.max(0, W - L * ppt)} height={VEL_H} fill="rgba(0,0,0,.22)" />
              {bendPts.length > 0 && <polyline fill="none" stroke={ch?.color ?? '#f2994a'} strokeWidth={1.5}
                points={[0, ...bendPts.map((q) => q.t), L].map((t) => `${t * ppt},${(1 - bendAt(bendPts, t)) * VEL_H / 2}`).join(' ')} />}
              {bendPts.map((q) => <circle key={q.t} cx={q.t * ppt} cy={(1 - q.v) * VEL_H / 2} r={3} fill={ch?.color ?? '#f2994a'} />)}
            </svg>
          </div>
        )}
      </div>
    </Window>
  );
}
