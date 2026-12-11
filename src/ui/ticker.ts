// Bucle de animación único: los componentes se suscriben y actualizan el DOM directamente
// (cabezal de reproducción, medidores, osciloscopio) sin re-renderizar React.
import { useEffect } from 'react';
import { engine } from '../audio/engine';

type Fn = (tick: number, playing: boolean) => void;
const subs = new Set<Fn>();
let running = false;

function loop() {
  const t = engine.getPosition();
  const pl = engine.playing;
  subs.forEach((f) => f(t, pl));
  requestAnimationFrame(loop);
}

export function useTicker(fn: Fn, deps: any[] = []) {
  useEffect(() => {
    subs.add(fn);
    if (!running) { running = true; requestAnimationFrame(loop); }
    return () => { subs.delete(fn); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
