import { describe, expect, it } from 'vitest';
import { fft, hannWindow, magnitudeSpectrum } from '../src/core/fft';

describe('fft', () => {
  it('bate com a DFT ingênua', () => {
    const n = 16;
    const signal = new Float64Array(n);
    for (let i = 0; i < n; i++) signal[i] = Math.sin(i * 0.7) + 0.3 * Math.cos(i * 2.1);

    const re = Float64Array.from(signal);
    const im = new Float64Array(n);
    fft(re, im);

    for (let k = 0; k < n; k++) {
      let dr = 0;
      let di = 0;
      for (let i = 0; i < n; i++) {
        const ang = (-2 * Math.PI * k * i) / n;
        dr += signal[i]! * Math.cos(ang);
        di += signal[i]! * Math.sin(ang);
      }
      expect(re[k]).toBeCloseTo(dr, 6);
      expect(im[k]).toBeCloseTo(di, 6);
    }
  });

  it('encontra o bin de uma senoide', () => {
    const sr = 32000;
    const size = 1024;
    const samples = new Float32Array(size);
    const freq = 1000;
    for (let i = 0; i < size; i++) samples[i] = Math.sin((2 * Math.PI * freq * i) / sr);
    const re = new Float64Array(size);
    const im = new Float64Array(size);
    const mag = new Float64Array(size / 2 + 1);
    magnitudeSpectrum(samples, 0, size, hannWindow(size), re, im, mag);
    let best = 0;
    for (let k = 1; k <= size / 2; k++) if (mag[k]! > mag[best]!) best = k;
    expect((best * sr) / size).toBeCloseTo(freq, -1);
  });
});
