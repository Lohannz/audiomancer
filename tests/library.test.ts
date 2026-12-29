import { describe, expect, it } from 'vitest';
import { decodePcm16, encodePcm16, fitGain, stemsForSave, trackId } from '../src/app/library';

describe('biblioteca — PCM 16 bits e id estável', () => {
  it('converte Float32 ↔ PCM 16 bits preservando o sinal (com clipping)', () => {
    const src = new Float32Array([0, 0.5, -0.5, 1, -1, 1.5, -1.5, 0.123456]);
    const pcm = encodePcm16(src);
    expect(pcm.byteLength).toBe(src.length * 2);
    const back = decodePcm16(pcm);
    expect(back[0]).toBeCloseTo(0, 4);
    expect(back[1]).toBeCloseTo(0.5, 3);
    expect(back[2]).toBeCloseTo(-0.5, 3);
    expect(back[3]).toBeGreaterThan(0.999);
    expect(back[4]).toBeCloseTo(-1, 3);
    expect(back[5]).toBeGreaterThan(0.999);
    expect(back[6]).toBeCloseTo(-1, 3);
    expect(back[7]).toBeCloseTo(0.123456, 3);
  });

  it('fitGain põe picos acima de 1 em ±1 e mantém o resto em ganho 1', () => {
    expect(fitGain(new Float32Array([0.2, -0.8, 0.5]))).toBe(1);
    expect(fitGain(new Float32Array([0.25, -2, 1]))).toBeCloseTo(0.5, 6);
  });

  it('salvar sem stems (null) preserva os stems e ganhos já salvos — não destrutivo', () => {
    const saved = stemsForSave({ drums: new Float32Array([0, 2, -2]), bass: new Float32Array([0.5, -0.5, 0.2]) }, null);
    expect(saved.stemsBlob).not.toBeNull();
    expect(saved.gains.drums).toBeCloseTo(0.5, 6);
    expect(saved.gains.bass).toBe(1);

    const kept = stemsForSave(null, { stems: saved.stemsBlob, gains: saved.gains });
    expect(kept.stemsBlob).toBe(saved.stemsBlob);
    expect(kept.gains).toEqual(saved.gains);
    expect(kept.bytes).toBe(saved.bytes);

    const empty = stemsForSave(null, null);
    expect(empty.stemsBlob).toBeNull();
    expect(empty.bytes).toBe(0);

    // stems novos substituem os antigos
    const replaced = stemsForSave({ piano: new Float32Array([0.1]) }, { stems: saved.stemsBlob, gains: saved.gains });
    expect(Object.keys(replaced.stemsBlob ?? {})).toEqual(['piano']);
  });

  it('mesma música (nome + tamanho) gera o mesmo id; nome ou tamanho diferente gera outro', () => {
    expect(trackId('Forget.mp3', 3390895)).toBe(trackId('Forget.mp3', 3390895));
    expect(trackId('Forget.mp3', 3390895)).not.toBe(trackId('Forget.mp3', 3390896));
    expect(trackId('Outra.mp3', 3390895)).not.toBe(trackId('Forget.mp3', 3390895));
  });
});
