import { describe, expect, it } from 'vitest';
import { allFinite, checkStems, STEM_LIMITS } from '../src/ml/stemCheck';
import { DEMUCS_STEM_KEYS, type DemucsStemKey, type DemucsStems } from '../src/ml/demucsTypes';

const KEYS: readonly DemucsStemKey[] = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

function stemsFrom(fn: (key: DemucsStemKey, i: number, n: number) => number, n = 100): DemucsStems {
  const out = {} as Record<DemucsStemKey, Float32Array>;
  for (const k of KEYS) {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = fn(k, i, n);
    out[k] = a;
  }
  return out;
}

function mixFrom(fn: (i: number, n: number) => number, n = 100): Float32Array {
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = fn(i, n);
  return a;
}

describe('stemCheck — diagnóstico da saída do Demucs', () => {
  it('allFinite detecta NaN e Inf', () => {
    expect(allFinite(new Float32Array([0, 1, -2]))).toBe(true);
    expect(allFinite(new Float32Array([0, NaN]))).toBe(false);
    expect(allFinite(new Float32Array([Infinity]))).toBe(false);
  });

  it('stems que somam a música: ok, sem avisos, resíduo baixo', () => {
    const mix = mixFrom((i) => Math.sin(i * 0.3) * 0.5);
    const stems = stemsFrom((_k, i) => Math.sin(i * 0.3) * 0.5 / KEYS.length);
    const h = checkStems(mix, stems);
    expect(h.ok).toBe(true);
    expect(h.reason).toBeNull();
    expect(h.warnings).toEqual([]);
    expect(h.residualDb).toBeLessThan(-20);
  });

  it('falhas duras: stem ausente, duração errada, NaN, todos mudos', () => {
    const mix = mixFrom(() => 0.1);
    const good = stemsFrom(() => 0.01);
    const missing = { ...good } as Partial<DemucsStems>;
    delete missing.piano;
    expect(checkStems(mix, missing).ok).toBe(false);
    expect(checkStems(mix, missing).reason).toContain('piano');

    const wrongLen = stemsFrom(() => 0.01, 20);
    expect(checkStems(mix, wrongLen).ok).toBe(false);

    const nan = stemsFrom(() => 0.01);
    nan.bass[5] = NaN;
    expect(checkStems(mix, nan).ok).toBe(false);
    expect(checkStems(mix, nan).reason).toContain('bass');

    const silent = stemsFrom(() => 0);
    expect(checkStems(mix, silent).ok).toBe(false);
    expect(checkStems(mix, silent).reason).toContain('mudos');
  });

  it('buraco de 1 s zerado nos stems é falha dura', () => {
    const n = 88200;
    const mix = mixFrom(() => 0.5, n);
    // stems só na segunda metade: o primeiro bloco de ~1 s some
    const stems = stemsFrom((k, i) => (i >= 44100 ? 0.5 / KEYS.length : 0), n);
    const h = checkStems(mix, stems);
    expect(h.ok).toBe(false);
    expect(h.reason).toMatch(/mudo/);
  });

  it('música muda: tudo zero é resposta certa (ok, resíduo -Infinity)', () => {
    const h = checkStems(new Float32Array(100), stemsFrom(() => 0));
    expect(h.ok).toBe(true);
    expect(h.residualDb).toBe(-Infinity);
  });

  it('resíduo alto e saturação são avisos (não invalidam a saída)', () => {
    const mix = mixFrom((i) => Math.sin(i * 0.5) * 0.5);
    // stems de "outra música" → soma não bate, mas ok deve continuar true
    const mismatch = stemsFrom((_k, i) => Math.cos(i * 0.7) * 0.4);
    const h1 = checkStems(mix, mismatch);
    expect(h1.ok).toBe(true);
    expect(h1.residualDb).toBeGreaterThan(STEM_LIMITS.residualDb);
    expect(h1.warnings.some((w) => w.includes('não bate'))).toBe(true);

    const hot = stemsFrom((k, i) => (k === 'drums' ? 2 : 0.01 * Math.sin(i)));
    const h2 = checkStems(mix, hot);
    expect(h2.ok).toBe(true);
    expect(h2.peak).toBeGreaterThan(1);
    expect(h2.warnings.some((w) => w.includes('saturada') || w.includes('±1'))).toBe(true);
  });
});
