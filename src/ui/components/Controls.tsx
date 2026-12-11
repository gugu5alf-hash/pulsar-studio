import { useRef, type CSSProperties, type ReactNode } from 'react';
import { checkpoint, hint, getState } from '../../state/store';
import { fromNorm, toNorm } from '../../audio/fxdefs';
import { showMenu, askText, type MenuItem } from '../dialog';
import { createAutomation } from '../../state/actions';
import { startLearn, removeMapping, mappingFor } from '../../midi/midi';

/** Entradas de menú de MIDI Learn para un control. */
function midiItems(items: MenuItem[], target: string | undefined, name: string) {
  if (!target) return;
  const m = mappingFor(target);
  items.push({ separator: true }, { label: m ? `MIDI Learn (asignado a CC ${m.cc})` : 'MIDI Learn', action: () => startLearn(target, name) });
  if (m) items.push({ label: 'Quitar asignación MIDI', action: () => removeMapping(target) });
}

interface Range { min: number; max: number; log?: boolean; options?: string[] }

/** Arrastre vertical genérico con captura del puntero. */
export function startDrag(e: React.PointerEvent | PointerEvent, onMove: (dx: number, dy: number, ev: PointerEvent) => void, onUp?: (ev: PointerEvent) => void) {
  const sx = e.clientX, sy = e.clientY;
  const move = (ev: PointerEvent) => onMove(ev.clientX - sx, ev.clientY - sy, ev);
  const up = (ev: PointerEvent) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onUp?.(ev); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

let lastWheel = 0;
function wheelCheckpoint(label: string) {
  const now = performance.now();
  if (now - lastWheel > 700) checkpoint(label);
  lastWheel = now;
}

export interface KnobProps extends Range {
  value: number;
  def: number;
  onChange: (v: number) => void; // sin historial (se hace checkpoint al iniciar el gesto)
  label?: string;
  name: string; // nombre para hint/historial
  fmt?: (v: number) => string;
  size?: number;
  bipolar?: boolean;
  automation?: string; // target automatizable (también asignable por MIDI)
  learn?: string; // target sólo asignable por MIDI Learn
  color?: string;
  title?: string;
}

export function Knob(props: KnobProps) {
  const { value, min, max, log, size = 26, bipolar, label, name, fmt = (v) => v.toFixed(2), color = '#f2994a' } = props;
  const n = Math.max(0, Math.min(1, toNorm(props, value)));
  const ang = -135 + n * 270;
  const r = size / 2 - 3;
  const cx = size / 2, cy = size / 2;
  const arc = (a0: number, a1: number) => {
    const p = (a: number) => [cx + r * Math.sin((a * Math.PI) / 180), cy - r * Math.cos((a * Math.PI) / 180)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0},${y0} A${r},${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${x1},${y1}`;
  };
  const a0 = bipolar ? 0 : -135;
  const set = (nn: number) => {
    const v = fromNorm(props, nn);
    props.onChange(v);
    hint(`${name}: ${fmt(v)}`);
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (e.ctrlKey || e.metaKey) { checkpoint(`Restablecer ${name}`); props.onChange(props.def); return; }
    checkpoint(`Ajustar ${name}`);
    const start = n;
    startDrag(e, (_dx, dy, ev) => set(start - dy / (ev.shiftKey ? 600 : 150)));
  };
  const onWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    wheelCheckpoint(`Ajustar ${name}`);
    set(n - Math.sign(e.deltaY) * (e.shiftKey ? 0.005 : 0.03));
  };
  const onContext = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const items: MenuItem[] = [
      { label: `${name}: ${fmt(value)}`, disabled: true },
      { separator: true },
      { label: 'Restablecer', action: () => { checkpoint(`Restablecer ${name}`); props.onChange(props.def); } },
      { label: 'Escribir valor…', action: async () => {
        const s = await askText(`Valor de ${name} (${min} … ${max})`, String(+value.toFixed(4)));
        const x = s == null ? NaN : parseFloat(s.replace(',', '.'));
        if (!isNaN(x)) { checkpoint(`Ajustar ${name}`); props.onChange(Math.min(max, Math.max(min, x))); }
      } },
    ];
    if (props.automation) items.push({ separator: true }, { label: 'Crear clip de automatización', action: () => createAutomation(props.automation!) });
    midiItems(items, props.automation ?? props.learn, name);
    showMenu(e, items);
  };
  return (
    <div className="knob" onPointerDown={onPointerDown} onWheel={onWheel} onContextMenu={onContext} onDoubleClick={() => { checkpoint(`Restablecer ${name}`); props.onChange(props.def); }}
      onMouseEnter={() => hint(`${props.title ?? name}: ${fmt(value)}  ·  arrastrar / rueda · Ctrl+clic o doble clic restablece · clic der. = menú`)} title={`${name}: ${fmt(value)}`}>
      <svg width={size} height={size}>
        <circle cx={cx} cy={cy} r={r + 1.5} fill="url(#kg)" stroke="#15191c" strokeWidth="1" />
        <path className="kring" d={arc(-135, 135)} stroke="#2a3034" strokeWidth="2.5" fill="none" />
        {Math.abs(ang - a0) > 0.5 && <path d={ang > a0 ? arc(a0, ang) : arc(ang, a0)} stroke={color} strokeWidth="2.5" fill="none" />}
        <line x1={cx} y1={cy} x2={cx + (r - 1) * Math.sin((ang * Math.PI) / 180)} y2={cy - (r - 1) * Math.cos((ang * Math.PI) / 180)} stroke="#eef2f4" strokeWidth="1.6" strokeLinecap="round" />
        <defs>
          <radialGradient id="kg" cx="40%" cy="30%"><stop offset="0" stopColor="#7a858e" /><stop offset="1" stopColor="#3b4349" /></radialGradient>
        </defs>
      </svg>
      {label && <span className="klabel">{label}</span>}
    </div>
  );
}

/** Fader vertical (volumen). */
export function Fader(props: { value: number; max?: number; def: number; onChange: (v: number) => void; name: string; fmt: (v: number) => string; height?: number; automation?: string }) {
  const { value, max = 1.25 } = props;
  const ref = useRef<HTMLDivElement>(null);
  // curva tipo "audio taper": posición = (v/max)^(1/2)
  const pos = Math.sqrt(Math.max(0, value) / max);
  const fromPos = (p: number) => Math.max(0, Math.min(1, p)) ** 2 * max;
  const zeroPos = Math.sqrt(1 / max);
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    if (e.ctrlKey || e.metaKey) { checkpoint(`Restablecer ${props.name}`); props.onChange(props.def); return; }
    checkpoint(`Ajustar ${props.name}`);
    const h = ref.current!.clientHeight - 12;
    const start = pos;
    startDrag(e, (_dx, dy, ev) => { const v = fromPos(start - dy / (ev.shiftKey ? h * 4 : h)); props.onChange(v); hint(`${props.name}: ${props.fmt(v)}`); });
  };
  const onContext = (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const items: MenuItem[] = [{ label: `${props.name}: ${props.fmt(value)}`, disabled: true }, { separator: true }, { label: 'Restablecer', action: () => { checkpoint(`Restablecer ${props.name}`); props.onChange(props.def); } }];
    if (props.automation) items.push({ label: 'Crear clip de automatización', action: () => createAutomation(props.automation!) });
    midiItems(items, props.automation, props.name);
    showMenu(e, items);
  };
  return (
    <div className="fader" ref={ref} onPointerDown={down} onContextMenu={onContext}
      onWheel={(e) => { e.stopPropagation(); wheelCheckpoint(`Ajustar ${props.name}`); const v = fromPos(pos - Math.sign(e.deltaY) * 0.02); props.onChange(v); hint(`${props.name}: ${props.fmt(v)}`); }}
      onMouseEnter={() => hint(`${props.name}: ${props.fmt(value)} · arrastrar · Ctrl+clic restablece`)} title={`${props.name}: ${props.fmt(value)}`}>
      <div className="track" />
      <div className="zero" style={{ top: `calc(6px + ${(1 - zeroPos) * 100}% - ${(1 - zeroPos) * 12}px)` }} />
      <div className="cap" style={{ top: `calc(6px + ${(1 - pos) * 100}% - ${(1 - pos) * 12}px)` }} />
    </div>
  );
}

/** Caja numérica arrastrable (estilo LCD). */
export function NumBox(props: { value: number; min: number; max: number; onChange: (v: number) => void; name: string; fmt?: (v: number) => string; width?: number; step?: number; style?: CSSProperties; onBegin?: () => void }) {
  const { value, min, max, step = 1 } = props;
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    props.onBegin ? props.onBegin() : checkpoint(`Ajustar ${props.name}`);
    const start = value;
    startDrag(e, (_dx, dy) => { const v = Math.max(min, Math.min(max, Math.round((start - dy / 6 * step) / step) * step)); props.onChange(v); });
  };
  return (
    <div className="numbox" style={{ width: props.width, ...props.style }} onPointerDown={down} title={`${props.name} (arrastrar o rueda)`}
      onWheel={(e) => { e.stopPropagation(); wheelCheckpoint(`Ajustar ${props.name}`); props.onChange(Math.max(min, Math.min(max, value - Math.sign(e.deltaY) * step))); }}
      onMouseEnter={() => hint(`${props.name}: ${props.fmt ? props.fmt(value) : value}`)}>
      {props.fmt ? props.fmt(value) : value}
    </div>
  );
}

export function IBtn(props: { icon: ReactNode; on?: boolean; onClick?: (e: React.MouseEvent) => void; title: string; className?: string; style?: CSSProperties }) {
  return (
    <button className={`ibtn ${props.on ? 'on' : ''} ${props.className ?? ''}`} style={props.style} onClick={props.onClick}
      onMouseEnter={() => hint(props.title)} title={props.title}>{props.icon}</button>
  );
}

export function useHint(text: string) { return { onMouseEnter: () => hint(text) }; }

export const isMac = () => /Mac/.test(navigator.platform);
export const prefs = () => getState().prefs;
