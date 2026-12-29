import { describe, expect, it } from 'vitest';
import { DEMUCS_STEM_KEYS, type DemucsStems } from '../src/ml/demucsTypes';
import { allFinite, checkStems } from '../src/ml/stemCheck';

const N = 8000;

/** Seis senoides diferentes; a música é a soma delas. */
function healthy(gain = 0.1): { mix: Float32Array; stems: DemucsStems } {
  const mix = new Float32Array(N);
  const stems = {} as DemucsStems;
  DEMUCS_STEM_KEYS.forEach((k, j) => {
    const s = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      s[i] = gain * Math.sin(i * 0.01 * (j + 1));
      mix[i] = mix[i]! + s[i]!;
    }
    stems[k] = s;
  });
  return { mix, stems };
}

describe('conferência da saída do Demucs', () => {
  it('aceita stems que somam de volta a música, inclusive com instrumentos mudos', () => {
    const { mix, stems } = healthy();
    expect(checkStems(mix, stems).ok).toBe(true);
    expect(checkStems(mix, stems).residualDb).toBeLessThan(-60);
    const piano = stems.piano;
    stems.piano = new Float32Array(N);
    for (let i = 0; i < N; i++) mix[i] = mix[i]! - piano[i]!;
    expect(checkStems(mix, stems).ok).toBe(true);
  });

  it('recusa um único NaN ou infinito no meio do stem', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const { mix, stems } = healthy();
      stems.vocals[4321] = bad;
      expect(allFinite(stems.vocals)).toBe(false);
      expect(checkStems(mix, stems)).toMatchObject({ ok: false, reason: 'o stem vocals veio com valores inválidos' });
    }
  });

  it('recusa saída toda muda, com duração errada ou que não tem nada a ver com a música', () => {
    const mute = healthy();
    for (const k of DEMUCS_STEM_KEYS) mute.stems[k] = new Float32Array(N);
    expect(checkStems(mute.mix, mute.stems).reason).toMatch(/mudos/);

    const noise = healthy();
    for (let i = 0; i < N; i++) noise.stems.drums[i] = i % 2 ? 9 : -9;
    expect(checkStems(noise.mix, noise.stems).reason).toMatch(/soma/);

    const short = healthy();
    short.stems.guitar = new Float32Array(N / 2);
    expect(checkStems(short.mix, short.stems).reason).toMatch(/duração/);
  });

  it('resultado só estranho é aceito com aviso: recusar custaria os instrumentos ao jogador', () => {
    const { mix, stems } = healthy();
    for (let i = 0; i < N; i++) stems.bass[i] = stems.bass[i]! + 0.25 * Math.cos(i * 0.37);
    const h = checkStems(mix, stems);
    expect(h.residualDb).toBeGreaterThan(-2);
    expect(h).toMatchObject({ ok: true, reason: null });
    expect(h.warning).toMatch(/soma/);
  });

  it('avisa de um trecho que voltou zerado no meio de uma música boa', () => {
    const n = 44100 * 6;
    const mix = new Float32Array(n);
    for (let i = 0; i < n; i++) mix[i] = 0.3 * Math.sin(i * 0.05);
    const stems = {} as DemucsStems;
    for (const k of DEMUCS_STEM_KEYS) stems[k] = new Float32Array(n);
    stems.other = mix.slice();
    expect(checkStems(mix, stems)).toMatchObject({ ok: true, warning: null });
    stems.other.fill(0, 44100 * 2, 44100 * 4);
    expect(checkStems(mix, stems).warning).toMatch(/voltaram mudos/);
  });

  it('música muda é aceita (não há o que separar)', () => {
    const { stems } = healthy(0);
    expect(checkStems(new Float32Array(N), stems).ok).toBe(true);
  });
});
