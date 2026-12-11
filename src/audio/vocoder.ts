// Phase vocoder con bloqueo de fase (identity phase locking, Laroche & Dolson).
// Cambia la duración sin cambiar el tono, y el tono sin cambiar la duración
// (estirar por ratio·2^(st/12) y luego remuestrear por 2^(st/12)).
// Código puro sin dependencias: se ejecuta dentro de un Worker (stretch.worker.ts).

function fftInPlace(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const TWO_PI = Math.PI * 2;
const wrap = (x: number) => x - TWO_PI * Math.round(x / TWO_PI);

/** Estira `x` en el tiempo por `alpha` (2 = el doble de largo) sin cambiar el tono. */
export function timeStretch(x: Float32Array, alpha: number, sr: number): Float32Array {
  const N = sr > 60000 ? 8192 : 4096;
  const Hs = N / 4;
  const Ha = Hs / alpha;
  const outLen = Math.max(1, Math.round(x.length * alpha));
  const out = new Float64Array(outLen + N * 2);
  const norm = new Float64Array(outLen + N * 2);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / N);
  const bins = N / 2 + 1;
  const prevPhase = new Float64Array(bins);
  const synPhase = new Float64Array(bins);
  const mag = new Float64Array(bins);
  const phase = new Float64Array(bins);
  const peaks = new Int32Array(bins);
  const re = new Float64Array(N), im = new Float64Array(N);
  const omega = new Float64Array(bins);
  for (let k = 0; k < bins; k++) omega[k] = (TWO_PI * k) / N;
  let first = true;
  // el marco m se analiza en m·Ha - N/2 y se sintetiza en m·Hs - N/2 (centrado)
  const frames = Math.ceil(outLen / Hs) + 2;
  for (let m = 0; m < frames; m++) {
    const aPos = Math.round(m * Ha) - N / 2;
    for (let i = 0; i < N; i++) { const j = aPos + i; re[i] = j >= 0 && j < x.length ? x[j] * win[i] : 0; im[i] = 0; }
    fftInPlace(re, im, false);
    for (let k = 0; k < bins; k++) { mag[k] = Math.hypot(re[k], im[k]); phase[k] = Math.atan2(im[k], re[k]); }
    if (first) {
      for (let k = 0; k < bins; k++) synPhase[k] = phase[k];
      first = false;
    } else {
      // picos espectrales
      let np = 0;
      for (let k = 2; k < bins - 2; k++) if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1] && mag[k] > mag[k - 2] && mag[k] >= mag[k + 2]) peaks[np++] = k;
      if (np === 0) peaks[np++] = 1;
      // fase de síntesis de cada pico según su frecuencia instantánea
      const peakSyn = new Float64Array(np);
      for (let i = 0; i < np; i++) {
        const k = peaks[i];
        const dphi = wrap(phase[k] - prevPhase[k] - Ha * omega[k]);
        const inst = omega[k] + dphi / Ha;
        peakSyn[i] = synPhase[k] + Hs * inst;
      }
      // bloqueo: cada bin sigue al pico de su región de influencia
      const newSyn = new Float64Array(bins);
      let pi = 0;
      for (let k = 0; k < bins; k++) {
        while (pi < np - 1 && Math.abs(peaks[pi + 1] - k) < Math.abs(peaks[pi] - k)) pi++;
        const pk = peaks[pi];
        newSyn[k] = peakSyn[pi] + (phase[k] - phase[pk]);
      }
      synPhase.set(newSyn);
    }
    prevPhase.set(phase);
    // síntesis
    for (let k = 0; k < bins; k++) { re[k] = mag[k] * Math.cos(synPhase[k]); im[k] = mag[k] * Math.sin(synPhase[k]); }
    for (let k = 1; k < N / 2; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    fftInPlace(re, im, true);
    const sPos = m * Hs - N / 2;
    for (let i = 0; i < N; i++) {
      const j = sPos + i;
      if (j < 0 || j >= out.length) continue;
      out[j] += re[i] * win[i];
      norm[j] += win[i] * win[i];
    }
  }
  const y = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) y[i] = norm[i] > 1e-6 ? out[i] / Math.max(norm[i], 0.1) : 0;
  return y;
}

/** Remuestreo por interpolación cúbica (Catmull-Rom): factor > 1 = más agudo y más corto. */
export function resample(x: Float32Array, factor: number, outLen: number): Float32Array {
  const y = new Float32Array(outLen);
  const at = (i: number) => (i < 0 ? x[0] : i >= x.length ? 0 : x[i]);
  for (let n = 0; n < outLen; n++) {
    const p = n * factor;
    const i = Math.floor(p), f = p - i;
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    y[n] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
  }
  return y;
}

/** Duración ×ratio y tono +semitones, independientes. */
export function stretchChannel(x: Float32Array, ratio: number, semitones: number, sr: number): Float32Array {
  const outLen = Math.max(1, Math.round(x.length * ratio));
  const pf = Math.pow(2, semitones / 12);
  if (Math.abs(semitones) < 1e-6) return Math.abs(ratio - 1) < 1e-6 ? x.slice() : timeStretch(x, ratio, sr);
  const st = timeStretch(x, ratio * pf, sr);
  return resample(st, pf, outLen);
}
