// Pista de tempo del Playlist: edita el mapa de tempo (project.bpm + project.tempo).
// El primer punto (tick 0) es el tempo inicial; los demás son cambios instantáneos o rampas lineales
// desde el punto anterior. Reproducción y exportación leen el mismo mapa (audio/tempo.ts).
import { getState, mutate, mutateSilent, checkpoint, hint } from '../../state/store';
import { startDrag } from '../components/Controls';
import { showMenu, askText } from '../dialog';
import { uid } from '../../util/misc';
import type { Project, TempoPoint } from '../../state/types';

interface Props { p: Project; ppt: number; width: number; height: number; snap: (t: number) => number }

const PAD = 6;

export function TempoLane({ p, ppt, width, height, snap }: Props) {
  const pts = [...p.tempo].sort((a, b) => a.tick - b.tick);
  const all = [p.bpm, ...pts.map((x) => x.bpm)];
  const lo = Math.min(60, Math.floor((Math.min(...all) - 5) / 10) * 10);
  const hi = Math.max(200, Math.ceil((Math.max(...all) + 5) / 10) * 10);
  const yOf = (bpm: number) => PAD + (1 - (bpm - lo) / (hi - lo)) * (height - PAD * 2);
  const bpmOf = (y: number, fine: boolean) => {
    const v = lo + (1 - (y - PAD) / (height - PAD * 2)) * (hi - lo);
    const r = fine ? Math.round(v * 10) / 10 : Math.round(v);
    return Math.max(20, Math.min(400, r));
  };

  // trazado: escalón (instantáneo) o recta (rampa)
  let d = `M0 ${yOf(p.bpm)}`;
  let prev = p.bpm;
  for (const pt of pts) {
    const x = pt.tick * ppt;
    if (pt.ramp) d += ` L${x} ${yOf(pt.bpm)}`;
    else d += ` L${x} ${yOf(prev)} L${x} ${yOf(pt.bpm)}`;
    prev = pt.bpm;
  }
  d += ` L${width} ${yOf(prev)}`;

  const local = (e: { clientX: number; clientY: number }, el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const dragPoint = (e: React.PointerEvent, id: string | null, svg: Element) => {
    // id null = tempo inicial (sólo vertical)
    startDrag(e, (_dx, _dy, ev) => {
      const q = local(ev, svg);
      const v = bpmOf(q.y, ev.shiftKey);
      if (id === null) { mutateSilent((dd) => { dd.bpm = v; }); hint(`Tempo inicial: ${v} BPM`); return; }
      const t = Math.max(1, snap(q.x / ppt));
      mutateSilent((dd) => {
        const x = dd.tempo.find((k) => k.id === id); if (!x) return;
        if (!dd.tempo.some((k) => k.id !== id && k.tick === t)) x.tick = t;
        x.bpm = v;
        dd.tempo.sort((a, b) => a.tick - b.tick);
      });
      hint(`Cambio de tempo: ${v} BPM`);
    });
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const svg = e.currentTarget;
    const q = local(e, svg);
    const t = snap(q.x / ppt);
    if (t <= 0) { checkpoint('Tempo'); dragPoint(e, null, svg); return; }
    const v = bpmOf(q.y, e.shiftKey);
    const id = uid('tp');
    checkpoint('Añadir cambio de tempo');
    mutateSilent((dd) => { dd.tempo = dd.tempo.filter((k) => k.tick !== t); dd.tempo.push({ id, tick: t, bpm: v, ramp: e.altKey }); dd.tempo.sort((a, b) => a.tick - b.tick); });
    dragPoint(e, id, svg);
  };

  const pointMenu = (e: React.MouseEvent, pt: TempoPoint | null) => {
    e.preventDefault(); e.stopPropagation();
    if (!pt) {
      showMenu(e, [
        { label: `Tempo inicial: ${p.bpm} BPM`, disabled: true }, { separator: true },
        { label: 'Escribir tempo inicial…', action: async () => { const v = parseFloat((await askText('Tempo inicial (BPM)', String(p.bpm))) ?? ''); if (v >= 20 && v <= 400) mutate('Tempo', (dd) => { dd.bpm = v; }); } },
        ...(p.tempo.length ? [{ label: 'Borrar todos los cambios de tempo', action: () => mutate('Borrar mapa de tempo', (dd) => { dd.tempo = []; }) }] : []),
      ]);
      return;
    }
    const upd = (label: string, f: (x: TempoPoint) => void) => mutate(label, (dd) => { const x = dd.tempo.find((k) => k.id === pt.id); if (x) f(x); });
    showMenu(e, [
      { label: `${pt.bpm} BPM`, disabled: true }, { separator: true },
      { label: 'Cambio instantáneo', checked: !pt.ramp, action: () => upd('Tempo instantáneo', (x) => { x.ramp = false; }) },
      { label: 'Rampa lineal desde el punto anterior', checked: pt.ramp, action: () => upd('Rampa de tempo', (x) => { x.ramp = true; }) },
      { label: 'Escribir BPM…', action: async () => { const v = parseFloat((await askText('Tempo (BPM)', String(pt.bpm))) ?? ''); if (v >= 20 && v <= 400) upd('Tempo', (x) => { x.bpm = v; }); } },
      { separator: true },
      { label: 'Eliminar', action: () => mutate('Eliminar cambio de tempo', (dd) => { dd.tempo = dd.tempo.filter((k) => k.id !== pt.id); }) },
    ]);
  };

  // marcas de referencia
  const refs = [lo, Math.round((lo + hi) / 2), hi];

  return (
    <svg className="tempo-lane" width={width} height={height} onPointerDown={onDown} onContextMenu={(e) => e.preventDefault()}>
      {refs.map((v) => <line key={v} x1={0} x2={width} y1={yOf(v)} y2={yOf(v)} stroke="#3a4248" strokeDasharray="2 4" />)}
      <path d={`${d} L${width} ${height} L0 ${height} Z`} fill="rgba(242,153,74,.10)" stroke="none" />
      <path d={d} fill="none" stroke="#f2994a" strokeWidth={1.5} />
      <g className="tp" onPointerDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); checkpoint('Tempo'); dragPoint(e, null, (e.currentTarget as SVGGElement).ownerSVGElement!); }}
        onContextMenu={(e) => pointMenu(e, null)} onDoubleClick={async (e) => { e.stopPropagation(); const v = parseFloat((await askText('Tempo inicial (BPM)', String(p.bpm))) ?? ''); if (v >= 20 && v <= 400) mutate('Tempo', (dd) => { dd.bpm = v; }); }}>
        <circle cx={4} cy={yOf(p.bpm)} r={5} />
        <text x={10} y={Math.max(10, yOf(p.bpm) - 6)}>{p.bpm}</text>
      </g>
      {pts.map((pt) => (
        <g key={pt.id} className={`tp ${pt.ramp ? 'ramp' : ''}`} data-tick={pt.tick}
          onPointerDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); checkpoint('Mover cambio de tempo'); dragPoint(e, pt.id, (e.currentTarget as SVGGElement).ownerSVGElement!); }}
          onContextMenu={(e) => pointMenu(e, pt)}
          onDoubleClick={async (e) => { e.stopPropagation(); const v = parseFloat((await askText('Tempo (BPM)', String(pt.bpm))) ?? ''); if (v >= 20 && v <= 400) mutate('Tempo', (dd) => { const x = dd.tempo.find((k) => k.id === pt.id); if (x) x.bpm = v; }); }}>
          <circle cx={pt.tick * ppt} cy={yOf(pt.bpm)} r={5} />
          <text x={pt.tick * ppt + 7} y={Math.max(10, yOf(pt.bpm) - 6)}>{pt.bpm}{pt.ramp ? ' ↗' : ''}</text>
        </g>
      ))}
    </svg>
  );
}

void getState;
