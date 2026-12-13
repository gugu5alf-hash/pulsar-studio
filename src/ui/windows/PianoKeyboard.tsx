// Teclado de piano en pantalla. Toca el MISMO instrumento que el teclado del PC y el MIDI: el canal del teclado
// (no crea ningún instrumento propio). Ratón con arrastre (glissando), varios punteros a la vez (acordes táctiles),
// Mayús+clic para mantener notas (acordes), velocity por altura del clic o fija, octava, nombres de nota, teclas
// activas de cualquier fuente, pedal de sustain, rueda de pitch bend con rango configurable y grabación en el
// Piano Roll (con la grabación armada y el transporte en marcha, igual que el teclado del PC).
import { useEffect, useRef, useState } from 'react';
import { useStore, setState, mutate, hint } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { useLive, liveNoteOn, liveNoteOff, setLiveSustain, livePitchBend, setLiveOctave, setLiveVelocity, liveTarget, liveAllOff } from '../../audio/live';
import { QWERTY_CODES } from '../keys';
import { ChordReadout } from '../components/ChordReadout';
import { NOTE_NAMES, isBlackKey } from '../../util/misc';

const SIZES: Record<string, (oct: number) => [number, number]> = {
  '37': (o) => [Math.max(0, (o - 1) * 12), Math.max(0, (o - 1) * 12) + 36],
  '49': (o) => [Math.max(0, (o - 1) * 12), Math.max(0, (o - 1) * 12) + 48],
  '61': (o) => [Math.max(0, (o - 2) * 12), Math.max(0, (o - 2) * 12) + 60],
  '88': () => [21, 108],
};
const codeLabel = (c: string) => c.replace(/^Key/, '').replace(/^Digit/, '').replace('Comma', ',').replace('Period', '.');

export function PianoKeyboard() {
  const live = useLive();
  const p = useStore((s) => s.project);
  const typing = useStore((s) => s.typingKeyboard);
  const recording = useStore((s) => s.recording);
  useStore((s) => s.pianoChannel); useStore((s) => s.selectedChannel);
  const target = liveTarget();
  const ch = p.channels.find((c) => c.id === target);
  const [size, setSize] = useState<string>(() => localStorage.getItem('pulsar.kbd.size') ?? '49');
  const [names, setNames] = useState<'c' | 'all' | 'none'>(() => (localStorage.getItem('pulsar.kbd.names') as any) ?? 'c');
  const [showPc, setShowPc] = useState(() => localStorage.getItem('pulsar.kbd.pc') !== '0');
  const [posVel, setPosVel] = useState(() => localStorage.getItem('pulsar.kbd.posvel') !== '0');
  // rueda de pitch bend: con retorno (como una rueda real, vuelve al centro al soltar) o fija (se queda donde se suelta)
  // Fijo por defecto (la barra se queda donde la sueltas); «Retorno» la devuelve al centro como una rueda real.
  // Clave nueva: la anterior guardaba «Retorno» en cuanto se abría el teclado, sin que nadie lo eligiera.
  const [bendHold, setBendHold] = useState(() => localStorage.getItem('pulsar.kbd.bendhold2') !== '0');
  useEffect(() => { localStorage.setItem('pulsar.kbd.bendhold2', bendHold ? '1' : '0'); }, [bendHold]);
  const bendHoldRef = useRef(bendHold); bendHoldRef.current = bendHold;
  const [latched, setLatched] = useState<Set<number>>(new Set());
  useEffect(() => { localStorage.setItem('pulsar.kbd.size', size); localStorage.setItem('pulsar.kbd.names', names); localStorage.setItem('pulsar.kbd.pc', showPc ? '1' : '0'); localStorage.setItem('pulsar.kbd.posvel', posVel ? '1' : '0'); }, [size, names, showPc, posVel]);
  const [lo, hi] = SIZES[size](live.octave);
  // punteros activos -> tecla (arrastre y multitáctil)
  const ptr = useRef(new Map<number, number>());
  const latchedRef = useRef(latched); latchedRef.current = latched;
  const velOf = (e: React.PointerEvent, el: HTMLElement) => {
    if (!posVel) return live.velocity;
    const r = el.getBoundingClientRect();
    return Math.max(0.05, Math.min(1, 0.15 + 0.85 * ((e.clientY - r.top) / r.height)));
  };
  const keyAt = (x: number, y: number): { key: number; el: HTMLElement } | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const k = el?.closest('[data-key]') as HTMLElement | null;
    return k ? { key: +k.dataset.key!, el: k } : null;
  };
  const down = (e: React.PointerEvent) => {
    const hit = keyAt(e.clientX, e.clientY); if (!hit) return;
    e.preventDefault();
    if (e.shiftKey) {
      // Mayús+clic: la nota queda pulsada (acordes); otro Mayús+clic la suelta
      const s = new Set(latchedRef.current);
      if (s.has(hit.key)) { s.delete(hit.key); liveNoteOff('mouse', hit.key); } else { s.add(hit.key); liveNoteOn('mouse', hit.key, velOf(e, hit.el)); }
      setLatched(s); return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    ptr.current.set(e.pointerId, hit.key);
    liveNoteOn('mouse', hit.key, velOf(e, hit.el));
  };
  const move = (e: React.PointerEvent) => {
    const cur = ptr.current.get(e.pointerId); if (cur === undefined) return;
    const hit = keyAt(e.clientX, e.clientY);
    if (!hit || hit.key === cur) return;
    // glissando: suelta la tecla anterior y toca la nueva
    if (!latchedRef.current.has(cur)) liveNoteOff('mouse', cur);
    ptr.current.set(e.pointerId, hit.key);
    liveNoteOn('mouse', hit.key, velOf(e, hit.el));
  };
  const up = (e: React.PointerEvent) => {
    const cur = ptr.current.get(e.pointerId); if (cur === undefined) return;
    ptr.current.delete(e.pointerId);
    if (!latchedRef.current.has(cur)) liveNoteOff('mouse', cur);
  };
  const releaseLatched = () => { for (const k of latchedRef.current) liveNoteOff('mouse', k); setLatched(new Set()); };
  const open = useStore((s) => !!s.windows.keyboard?.open);
  useEffect(() => { if (!open) { for (const k of latchedRef.current) liveNoteOff('mouse', k); for (const k of ptr.current.values()) liveNoteOff('mouse', k); ptr.current.clear(); if (latchedRef.current.size) setLatched(new Set()); } }, [open]);
  // etiquetas del teclado del PC
  const pcLabel = new Map<number, string>();
  if (showPc) for (const [code, off] of Object.entries(QWERTY_CODES)) { const k = live.octave * 12 + off; if (!pcLabel.has(k)) pcLabel.set(k, codeLabel(code)); }
  // geometría: teclas blancas iguales; las negras encima
  const whites: number[] = []; for (let k = lo; k <= hi; k++) if (!isBlackKey(k)) whites.push(k);
  const wPct = 100 / whites.length;
  const whiteIndex = (k: number) => whites.indexOf(k);
  const label = (k: number) => {
    if (names === 'none') return '';
    if (names === 'c' && k % 12 !== 0) return '';
    return NOTE_NAMES[k % 12] + Math.floor(k / 12);
  };
  // rueda de pitch bend: vuelve al centro al soltar, salvo en modo «Fijo» (doble clic: al centro)
  const wheel = useRef<HTMLDivElement>(null);
  const wheelMoved = useRef(false); // el doble clic solo centra si no se arrastró (si no, reajustar rápido la devolvía al centro)
  const wheelDown = (e: React.PointerEvent) => {
    if (e.button === 2) return; // clic derecho: al centro (onContextMenu)
    e.preventDefault(); try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* puntero ya liberado */ }
    const y0 = e.clientY;
    if (e.detail <= 1) wheelMoved.current = false;
    const set = (y: number) => { const r = wheel.current!.getBoundingClientRect(); livePitchBend(1 - 2 * ((y - r.top) / r.height)); };
    set(e.clientY);
    const mv = (ev: PointerEvent) => { if (Math.abs(ev.clientY - y0) > 3) wheelMoved.current = true; set(ev.clientY); };
    const end = () => {
      if (!bendHoldRef.current) livePitchBend(0);
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  const range = ch?.bendRange ?? 2;
  const activeCount = Object.keys(live.active).length;
  return (
    <Window id="keyboard" title="Teclado" icon={Icon.piano} minW={560} minH={170}
      titleExtra={<span style={{ color: '#9aa5ad', fontWeight: 400 }}>· toca: {ch ? ch.name : '(sin canal)'}</span>}>
      <div className="toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
        <span className="lbl">Canal</span>
        <select className="sel" value={target ?? ''} title="Instrumento que tocan el teclado en pantalla, el teclado del PC y el MIDI"
          onChange={(e) => { liveAllOff(); if (useLive.getState().bend) livePitchBend(0); setState({ pianoChannel: e.target.value, selectedChannel: e.target.value }); }}>
          {p.channels.map((c) => <option key={c.id} value={c.id}>{c.name}{c.kind === 'multi' ? ` (${c.instrumentName ?? 'instrumento'})` : c.kind === 'plugin' ? ' (plugin)' : c.kind === 'synth' ? ' (Tri-Synth)' : ' (sampler)'}</option>)}
        </select>
        <span className="lbl">Octava</span>
        <button className="tbtn" onClick={() => setLiveOctave(live.octave - 1)} title="Bajar octava (también tecla −)">−</button>
        <span className="lbl" style={{ minWidth: 26, textAlign: 'center' }}>C{live.octave}</span>
        <button className="tbtn" onClick={() => setLiveOctave(live.octave + 1)} title="Subir octava (también tecla +)">+</button>
        <span className="lbl">Velocity</span>
        <input type="range" min={1} max={127} value={Math.round(live.velocity * 127)} onChange={(e) => setLiveVelocity(+e.target.value / 127)} style={{ width: 90 }} title="Velocity del teclado del PC y del ratón" />
        <span className="lbl" style={{ minWidth: 22 }}>{Math.round(live.velocity * 127)}</span>
        <label className="lbl" title="La velocity depende de la altura del clic en la tecla (abajo = más fuerte)"><input type="checkbox" checked={posVel} onChange={(e) => setPosVel(e.target.checked)} /> por altura</label>
        <button className={`tbtn ${live.sustain ? 'on' : ''}`} onPointerDown={(e) => { e.preventDefault(); setLiveSustain(!live.sustain); }} title="Pedal de sustain (también CC64 del MIDI)">Sustain</button>
        <button className={`tbtn ${typing ? 'on' : ''}`} onClick={() => setState({ typingKeyboard: !typing })} title="Teclado del PC como piano (Z S X D C… / Q 2 W 3 E…)">PC</button>
        {latched.size > 0 && <button className="tbtn" onClick={releaseLatched} title="Soltar las notas mantenidas con Mayús+clic">Soltar {latched.size}</button>}
        <ChordReadout big />
        <span style={{ flex: 1 }} />
        <span className="lbl">Nombres</span>
        <select className="sel" value={names} onChange={(e) => setNames(e.target.value as any)}><option value="c">solo C</option><option value="all">todas</option><option value="none">ninguno</option></select>
        <label className="lbl"><input type="checkbox" checked={showPc} onChange={(e) => setShowPc(e.target.checked)} /> teclas del PC</label>
        <select className="sel" value={size} onChange={(e) => setSize(e.target.value)} title="Número de teclas">{Object.keys(SIZES).map((s) => <option key={s} value={s}>{s} teclas</option>)}</select>
        <span className="lbl" style={{ color: recording ? '#ff7a6f' : '#8d989f' }}>{recording ? '● grabando en el Piano Roll' : ''} {activeCount ? `${activeCount} sonando` : ''}</span>
      </div>
      <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 6, padding: 6 }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, width: 46 }}>
          <div ref={wheel} data-testid="bend-wheel" onPointerDown={wheelDown} onDoubleClick={() => { if (!wheelMoved.current) livePitchBend(0); }} onContextMenu={(e) => { e.preventDefault(); livePitchBend(0); }}
            title={bendHold ? 'Pitch bend fijo: se queda donde lo sueltas (clic derecho o doble clic: al centro)' : 'Pitch bend con retorno: vuelve al centro al soltar, como una rueda real (clic derecho o doble clic: al centro)'}
            style={{ flex: 1, width: 22, touchAction: 'none', borderRadius: 6, background: 'linear-gradient(#2b3237,#14181b)', border: '1px solid #0b0d0f', position: 'relative', cursor: 'ns-resize' }}>
            <div style={{ position: 'absolute', left: 2, right: 2, height: 10, borderRadius: 3, background: '#f2994a', top: `calc(${(1 - live.bend) * 50}% - 5px)` }} />
          </div>
          <span className="lbl" style={{ fontSize: 10, cursor: 'pointer' }} title="Clic: pitch bend al centro" onClick={() => livePitchBend(0)}>{live.bend >= 0 ? '+' : ''}{(live.bend * range).toFixed(1)} st</span>
          <button className={`tbtn ${bendHold ? 'on' : ''}`} data-testid="bend-hold" style={{ fontSize: 9, padding: '0 2px', width: 50, fontWeight: 600, ...(bendHold ? {} : { color: '#f2994a', borderColor: '#f2994a' }) }}
            title={bendHold ? 'Fijo: la rueda se queda donde la sueltas. Clic para que vuelva sola al centro' : 'Retorno: la rueda vuelve sola al centro. Clic para que se quede donde la sueltas'}
            onClick={() => { const on = !bendHold; setBendHold(on); if (!on) livePitchBend(0); hint(on ? 'Pitch bend fijo: se queda donde lo sueltas (doble clic en la rueda: al centro)' : 'Pitch bend con retorno: vuelve al centro al soltar'); }}>{bendHold ? '🔒 Fijo' : '↺ Retorno'}</button>
          <select className="sel" value={range} disabled={!ch || ch.kind === 'plugin'} title={ch?.kind === 'plugin' ? 'Los plugins usan su propio rango de pitch bend' : 'Rango del pitch bend del canal (semitonos)'}
            onChange={(e) => { const v = +e.target.value; if (ch) mutate('Rango de pitch bend', (d) => { const c = d.channels.find((x) => x.id === ch.id); if (c) c.bendRange = v; }); hint(`Rango de pitch bend: ±${v} semitonos`); }}
            style={{ width: 46 }}>
            {[1, 2, 3, 4, 5, 7, 12, 24].map((v) => <option key={v} value={v}>±{v}</option>)}
          </select>
        </div>
        <div className="pkbd" data-testid="piano-keys" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          style={{ position: 'relative', flex: 1, minWidth: 0, userSelect: 'none', touchAction: 'none' }}>
          {whites.map((k, i) => {
            const a = live.active[k];
            return (
              <div key={k} data-key={k} className={`pk white ${a ? (a.sustained ? 'sus' : 'on') : ''} ${latched.has(k) ? 'latched' : ''}`}
                style={{ left: `${i * wPct}%`, width: `${wPct}%` }}>
                {pcLabel.has(k) && <span className="pc">{pcLabel.get(k)}</span>}
                <span className="nm">{label(k)}</span>
              </div>
            );
          })}
          {Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).filter(isBlackKey).map((k) => {
            const wi = whiteIndex(k - 1); if (wi < 0) return null;
            const a = live.active[k];
            return (
              <div key={k} data-key={k} className={`pk black ${a ? (a.sustained ? 'sus' : 'on') : ''} ${latched.has(k) ? 'latched' : ''}`}
                style={{ left: `${(wi + 1) * wPct - wPct * 0.31}%`, width: `${wPct * 0.62}%` }}>
                {pcLabel.has(k) && <span className="pc">{pcLabel.get(k)}</span>}
                {names === 'all' && <span className="nm">{label(k)}</span>}
              </div>
            );
          })}
        </div>
      </div>
    </Window>
  );
}
