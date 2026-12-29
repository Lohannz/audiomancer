import { RealFFT } from '../ml/fft';

/**
 * FFT radix-2 in-place (tamanho potência de 2). `fft(re, im)` transforma
 * re/im no domínio da frequência. Sem dependências: roda no Node e no browser.
 */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n !== im.length || (n & (n - 1)) !== 0) {
    throw new Error('FFT precisa de arrays do mesmo tamanho, potência de 2');
  }
  // bit reversal
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

let real: RealFFT | null = null;
let frame = new Float64Array(0);

/** Espectro de magnitude (bins 0..n/2, inclusive) de uma janela real. `re`/`im` são rascunho. */
export function magnitudeSpectrum(
  samples: Float32Array,
  start: number,
  size: number,
  window: Float64Array,
  re: Float64Array,
  im: Float64Array,
  out: Float64Array,
): void {
  if (real?.size !== size) real = new RealFFT(size);
  if (frame.length !== size) frame = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const idx = start + i;
    frame[i] = idx >= 0 && idx < samples.length ? samples[idx]! * window[i]! : 0;
  }
  real.forward(frame, re, im);
  const half = size >> 1;
  for (let k = 0; k <= half; k++) out[k] = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!);
}

/** Janela de Hann (suaviza vazamento espectral). */
export function hannWindow(size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  }
  return w;
}
