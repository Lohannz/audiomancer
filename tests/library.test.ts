import { describe, expect, it } from 'vitest';
import { decodePcm16, encodePcm16, trackId } from '../src/app/library';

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

  it('mesma música (nome + tamanho) gera o mesmo id; nome ou tamanho diferente gera outro', () => {
    expect(trackId('Forget.mp3', 3390895)).toBe(trackId('Forget.mp3', 3390895));
    expect(trackId('Forget.mp3', 3390895)).not.toBe(trackId('Forget.mp3', 3390896));
    expect(trackId('Outra.mp3', 3390895)).not.toBe(trackId('Forget.mp3', 3390895));
  });
});
