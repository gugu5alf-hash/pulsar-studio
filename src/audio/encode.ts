// Codificación de exportaciones: WAV (render.ts), MP3 (LAME) y Ogg Vorbis (libvorbis),
// ambos compilados a WebAssembly (paquete wasm-media-encoders, binarios incluidos en el build).
import { encodeWav } from './render';

export type ExportFormat = 'wav' | 'mp3' | 'ogg';
export interface EncodeOpts {
  format: ExportFormat;
  wavBits?: 16 | 24 | 32;
  mp3Mode?: 'cbr' | 'vbr';
  mp3Bitrate?: 128 | 160 | 192 | 224 | 256 | 320;
  mp3Vbr?: number; // 0 (mejor) … 9
  oggQuality?: number; // -1 … 10
}
export const MP3_BITRATES = [128, 160, 192, 224, 256, 320] as const;
export const MP3_RATES = [32000, 44100, 48000];
export const extOf = (f: ExportFormat) => (f === 'wav' ? 'wav' : f === 'mp3' ? 'mp3' : 'ogg');

type Enc = { configure(p: Record<string, unknown>): void; encode(s: Float32Array[]): Uint8Array; finalize(): Uint8Array };
let mp3: Promise<Enc> | null = null, ogg: Promise<Enc> | null = null;
async function encoder(kind: 'mp3' | 'ogg'): Promise<Enc> {
  const m = await import('wasm-media-encoders');
  if (kind === 'mp3') return (mp3 ??= m.createMp3Encoder() as unknown as Promise<Enc>);
  return (ogg ??= m.createOggEncoder() as unknown as Promise<Enc>);
}

async function runEncoder(enc: Enc, buf: AudioBuffer, onProgress?: (f: number) => void): Promise<Uint8Array[]> {
  const chs = Math.min(2, buf.numberOfChannels);
  const data = Array.from({ length: chs }, (_, i) => buf.getChannelData(i));
  const parts: Uint8Array[] = [];
  const BLOCK = 1152 * 64;
  for (let i = 0; i < buf.length; i += BLOCK) {
    const out = enc.encode(data.map((d) => d.subarray(i, Math.min(buf.length, i + BLOCK))));
    if (out.length) parts.push(out.slice()); // el buffer pertenece al codificador: hay que copiarlo
    if ((i / BLOCK) % 8 === 0) { onProgress?.(i / buf.length); await new Promise((r) => setTimeout(r, 0)); }
  }
  const fin = enc.finalize();
  if (fin.length) parts.push(fin.slice());
  onProgress?.(1);
  return parts;
}

/** Codifica un buffer al formato pedido. MP3 sólo admite 32/44,1/48 kHz: otras frecuencias las convierte LAME a 48 kHz. */
export async function encodeAudio(buf: AudioBuffer, o: EncodeOpts, onProgress?: (f: number) => void): Promise<Blob> {
  if (o.format === 'wav') return encodeWav(buf, o.wavBits ?? 24);
  const channels = (Math.min(2, buf.numberOfChannels) as 1 | 2);
  if (o.format === 'mp3') {
    const enc = await encoder('mp3');
    const outputSampleRate = MP3_RATES.includes(buf.sampleRate) ? undefined : 48000;
    if (o.mp3Mode === 'vbr') enc.configure({ sampleRate: buf.sampleRate, channels, vbrQuality: o.mp3Vbr ?? 0, ...(outputSampleRate ? { outputSampleRate } : {}) });
    else enc.configure({ sampleRate: buf.sampleRate, channels, bitrate: o.mp3Bitrate ?? 320, ...(outputSampleRate ? { outputSampleRate } : {}) });
    const parts = await runEncoder(enc, buf, onProgress);
    // VBR: sin cabecera Xing los reproductores calculan mal la duración y no pueden buscar bien
    const xing = o.mp3Mode === 'vbr' ? xingFrame(concat(parts)) : null;
    return new Blob((xing ? [xing, ...parts] : parts) as BlobPart[], { type: 'audio/mpeg' });
  }
  const enc = await encoder('ogg');
  enc.configure({ sampleRate: buf.sampleRate, channels, vbrQuality: o.oggQuality ?? 6 });
  return new Blob(await runEncoder(enc, buf, onProgress) as BlobPart[], { type: 'audio/ogg' });
}

/** Bitrate aproximado de Vorbis según la calidad (estéreo 44,1 kHz, tabla de referencia de libvorbis). */
export function oggKbps(q: number) {
  const t: Record<number, number> = { [-1]: 45, 0: 64, 1: 80, 2: 96, 3: 112, 4: 128, 5: 160, 6: 192, 7: 224, 8: 256, 9: 320, 10: 500 };
  return t[Math.round(q)] ?? 192;
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Trama MP3 vacía con cabecera Xing (nº de tramas, bytes y tabla de búsqueda) para archivos VBR (MPEG-1 capa III). */
function xingFrame(mp3: Uint8Array): Uint8Array | null {
  const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const SR = [44100, 48000, 32000];
  const offs: number[] = [];
  let i = 0, first = -1;
  while (i + 4 <= mp3.length) {
    if (mp3[i] !== 0xff || (mp3[i + 1] & 0xfe) !== 0xfa) { i++; continue; } // MPEG-1, capa III
    const bi = mp3[i + 2] >> 4, si = (mp3[i + 2] >> 2) & 3, pad = (mp3[i + 2] >> 1) & 1;
    if (bi === 0 || bi === 15 || si === 3) { i++; continue; }
    const len = Math.floor((144000 * BR[bi]) / SR[si]) + pad;
    if (first < 0) first = i;
    offs.push(i);
    i += len;
  }
  if (first < 0 || !offs.length) return null;
  const si = (mp3[first + 2] >> 2) & 3;
  const mono = (mp3[first + 3] >> 6) === 3;
  const flen = Math.floor((144000 * 128) / SR[si]);
  const f = new Uint8Array(flen);
  f[0] = 0xff; f[1] = mp3[first + 1]; f[2] = (9 << 4) | (si << 2); f[3] = mp3[first + 3];
  const x = 4 + (mono ? 17 : 32);
  const dv = new DataView(f.buffer);
  f.set([0x58, 0x69, 0x6e, 0x67], x); // "Xing"
  dv.setUint32(x + 4, 0x7); // tramas + bytes + TOC
  const total = mp3.length + flen;
  dv.setUint32(x + 8, offs.length + 1);
  dv.setUint32(x + 12, total);
  for (let k = 0; k < 100; k++) {
    const fi = Math.min(offs.length - 1, Math.floor((k / 100) * offs.length));
    f[x + 16 + k] = Math.min(255, Math.floor(((offs[fi] + flen) / total) * 256));
  }
  return f;
}
