// Nombre del acorde que suena en vivo (teclado del PC, teclado en pantalla y MIDI: todo pasa por live.ts).
import { useMemo } from 'react';
import { useLive } from '../../audio/live';
import { detectChord } from '../../audio/chords';
import { hint } from '../../state/store';

export function useLiveChord() {
  const active = useLive((s) => s.active);
  return useMemo(() => detectChord(Object.keys(active).map(Number)), [active]);
}

/** Compacto (barra superior): solo el cifrado, con la descripción al pasar el ratón. */
export function ChordReadout({ big = false }: { big?: boolean }) {
  const chord = useLiveChord();
  const tip = chord ? `${chord.name} · ${chord.desc} · notas: ${chord.notes.join(' ')}` : 'Detector de acordes: toca varias notas (teclado del PC, en pantalla o MIDI)';
  if (big) {
    return (
      <div data-testid="chord-big" title={tip} style={{ display: 'flex', alignItems: 'baseline', gap: 6, minWidth: 210, padding: '1px 8px', borderRadius: 4, background: '#14181b', border: '1px solid #0b0d0f' }}>
        <span style={{ fontSize: 15, fontWeight: 700, color: chord ? '#f2994a' : '#4d5860', minWidth: 52 }}>{chord ? chord.name : '—'}</span>
        <span style={{ fontSize: 10, color: '#9aa5ad', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 220 }}>{chord ? `${chord.desc} · ${chord.notes.join(' ')}` : 'acorde'}</span>
      </div>
    );
  }
  return (
    <div data-testid="chord-top" onMouseEnter={() => hint(tip)} title={tip}
      style={{ width: 66, height: 30, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', borderRadius: 3, background: '#14181b', border: '1px solid #0b0d0f', overflow: 'hidden' }}>
      <span style={{ fontSize: 13, fontWeight: 700, color: chord ? '#f2994a' : '#4d5860', whiteSpace: 'nowrap' }}>{chord ? chord.name : '—'}</span>
      <span style={{ fontSize: 8, color: '#8d979f', fontWeight: 700 }}>ACORDE</span>
    </div>
  );
}
