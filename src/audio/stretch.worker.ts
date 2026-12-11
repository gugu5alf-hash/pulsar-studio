// Worker de time-stretch: procesa fuera del hilo de la interfaz.
import { stretchChannel } from './vocoder';

self.onmessage = (e: MessageEvent) => {
  const { id, chans, ratio, pitch, sr } = e.data as { id: number; chans: Float32Array[]; ratio: number; pitch: number; sr: number };
  try {
    const out = chans.map((c) => stretchChannel(c, ratio, pitch, sr));
    (self as unknown as Worker).postMessage({ id, chans: out }, out.map((c) => c.buffer));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
