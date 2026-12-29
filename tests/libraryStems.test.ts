import { describe, expect, it } from 'vitest';
import { decodePcm16, encodePcm16, fitGain, savedStemsProblem } from '../src/app/library';
import type { StemMap } from '../src/core/stemAnalysis';
import { DEMUCS_STEM_KEYS as STEM_KEYS } from '../src/ml/demucsTypes';

const SECONDS = 3;
const tone = (rate: number, hz: number, amp: number): Float32Array =>
  Float32Array.from({ length: rate * SECONDS }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));

/** Música de dois tons cujos stems somam a mistura. */
function song(): { mix: Float32Array; stems: StemMap } {
  const low = tone(32000, 110, 0.3);
  const high = tone(32000, 440, 0.2);
  const stems: StemMap = {};
  for (const k of STEM_KEYS) stems[k] = new Float32Array(44100 * SECONDS);
  stems.bass = tone(44100, 110, 0.3);
  stems.guitar = tone(44100, 440, 0.2);
  return { mix: low.map((v, i) => v + high[i]!), stems };
}

describe('biblioteca — stems salvos', () => {
  it('stem acima de 0 dB volta com o pico inteiro, sem corte', () => {
    const loud = tone(8000, 200, 1.6);
    const k = fitGain(loud);
    const back = decodePcm16(encodePcm16(loud.map((v) => v * k)));
    let worst = 0;
    for (let i = 0; i < loud.length; i++) worst = Math.max(worst, Math.abs(back[i]! / k - loud[i]!));
    expect(worst).toBeLessThan(0.001);
    expect(fitGain(tone(8000, 200, 0.9))).toBe(1);
  });

  it('aceita stems bons, mesmo com a duração arredondada', () => {
    const { mix, stems } = song();
    expect(savedStemsProblem(mix, stems)).toBeNull();
    stems.bass = stems.bass!.subarray(0, stems.bass!.length - 40);
    expect(savedStemsProblem(mix, stems)).toBeNull();
  });

  it('recusa stems mudos, faltando ou de outra duração', () => {
    const { mix, stems } = song();
    const mute: StemMap = {};
    for (const k of STEM_KEYS) mute[k] = new Float32Array(44100 * SECONDS);
    expect(savedStemsProblem(mix, mute)).toMatch(/mudos/);
    expect(savedStemsProblem(mix, { ...stems, piano: undefined })).toMatch(/piano/);
    expect(savedStemsProblem(mix, { ...stems, bass: new Float32Array(44100) })).toMatch(/duração/);
  });

  it('amostra inválida vira silêncio no arquivo, não estouro', () => {
    expect([...new Int16Array(encodePcm16(new Float32Array([NaN, 2, -2, 0])))]).toEqual([0, 32767, -32768, 0]);
  });
});
