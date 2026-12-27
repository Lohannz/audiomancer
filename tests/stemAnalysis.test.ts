import { describe, expect, it } from 'vitest';
import { ANALYSIS_FPS, frameAt, signatureOf } from '../src/core/analysis';
import { CHANNEL_STEMS, timelineFromStems, type StemMap } from '../src/core/stemAnalysis';
import { CHANNEL_IDS, type ChannelId, type Frame, type Timeline } from '../src/core/types';

const SR = 32000;
const DUR = 4;
const LEN = DUR * SR;

function baseTimeline(dur = DUR): Timeline {
  const n = Math.floor(dur * ANALYSIS_FPS) + 1;
  const frames: Frame[] = Array.from({ length: n }, () => ({
    energy: 0.5,
    centroid: 0.4,
    intensity: { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 },
    onset: { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 },
    active: { drummer: false, basser: false, guiter: false, synth: false, vox: false, piano: false },
  }));
  return {
    fps: ANALYSIS_FPS,
    duration: dur,
    frames,
    sections: [
      {
        start: 0,
        end: dur,
        label: 'ataque',
        energy: 0.5,
        mix: { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.2, piano: 0 },
      },
    ],
  };
}

/** Tom (senoide) tocando só nos trechos [início, fim) em segundos. */
function tone(segments: Array<[number, number]>, freq: number, amp: number): Float32Array {
  const out = new Float32Array(LEN);
  for (const [a, b] of segments) {
    const i0 = Math.floor(a * SR);
    const i1 = Math.min(LEN, Math.floor(b * SR));
    for (let i = i0; i < i1; i++) {
      const t = i / SR - a;
      const env = Math.min(1, t / 0.008) * Math.min(1, (b * SR - i) / (0.02 * SR));
      out[i] = out[i]! + amp * env * Math.sin(2 * Math.PI * freq * (i / SR));
    }
  }
  return out;
}

/** Batidas percussivas curtas (transientes) nos tempos dados. */
function hits(times: number[], amp: number): Float32Array {
  const out = new Float32Array(LEN);
  for (const t0 of times) {
    const s = Math.floor(t0 * SR);
    for (let i = 0; i < SR * 0.14 && s + i < LEN; i++) {
      const t = i / SR;
      out[s + i] = out[s + i]! + amp * Math.sin(2 * Math.PI * 95 * t) * Math.exp(-t / 0.03);
    }
  }
  return out;
}

function mixOf(stems: Float32Array[]): Float32Array {
  const out = new Float32Array(LEN);
  for (const s of stems) for (let i = 0; i < LEN; i++) out[i] = out[i]! + s[i]!;
  return out;
}

function activeFraction(tl: Timeline, from: number, to: number, c: ChannelId): number {
  let yes = 0;
  let n = 0;
  for (let t = from; t < to; t += 0.05) {
    if (frameAt(tl, t).active[c]) yes++;
    n++;
  }
  return yes / Math.max(1, n);
}

describe('timelineFromStems — uma classe por stem (Demucs 6 stems)', () => {
  it('cada canal lê apenas o próprio instrumento; piano não vaza para o synth', () => {
    expect(CHANNEL_STEMS.piano).toEqual(['piano']);
    expect(CHANNEL_STEMS.synth).toEqual(['other']);
    expect(CHANNEL_STEMS.guiter).toEqual(['guitar']);

    const drums = hits([0.25, 1.25, 2.25, 3.25], 0.8);
    const bass = tone([[0, 1]], 80, 0.5);
    const guitar = tone([[0, 4]], 380, 0.3);
    const other = tone([[2.5, 3.8]], 1300, 0.3);
    const vocals = tone([[3, 4]], 3200, 0.3);
    const piano = tone([[0.5, 1.5]], 2000, 0.45);
    const stems: StemMap = { drums, bass, other, vocals, guitar, piano };
    const full = mixOf([drums, bass, guitar, other, vocals, piano]);
    const tl = timelineFromStems(baseTimeline(), full, stems, SR, SR);

    // Basser (baixo) só nos 0–1 s
    expect(activeFraction(tl, 0.15, 0.9, 'basser')).toBeGreaterThan(0.8);
    expect(activeFraction(tl, 2.0, 3.8, 'basser')).toBeLessThan(0.1);
    // Guiter (guitarra) a música toda
    expect(activeFraction(tl, 0.2, 3.8, 'guiter')).toBeGreaterThan(0.85);
    // Piano só em 0.5–1.5 s e NÃO contamina o Synth
    expect(activeFraction(tl, 0.7, 1.4, 'piano')).toBeGreaterThan(0.8);
    expect(activeFraction(tl, 2.0, 3.8, 'piano')).toBeLessThan(0.1);
    expect(activeFraction(tl, 0.7, 1.4, 'synth')).toBeLessThan(0.1);
    // Synth (other) só em 2.5–3.8 s
    expect(activeFraction(tl, 2.7, 3.7, 'synth')).toBeGreaterThan(0.8);
    expect(activeFraction(tl, 0.2, 2.0, 'synth')).toBeLessThan(0.1);
    // Vocal só em 3–4 s
    expect(activeFraction(tl, 3.2, 3.9, 'vox')).toBeGreaterThan(0.8);
    expect(activeFraction(tl, 0.2, 2.5, 'vox')).toBeLessThan(0.1);
    // Drummer: ataques perto das 4 batidas e nada entre elas
    expect(activeFraction(tl, 0.2, 3.8, 'drummer')).toBeGreaterThan(0.1);
    expect(activeFraction(tl, 0.55, 1.05, 'drummer')).toBeLessThan(0.1);
    expect(activeFraction(tl, 1.55, 2.05, 'drummer')).toBeLessThan(0.1);
    const beatTimes: number[] = [];
    for (let i = 0; i < tl.frames.length; i++) {
      if (tl.frames[i]!.onset.drummer > 0.24) beatTimes.push(i / tl.fps);
    }
    for (const t of [0.25, 1.25, 2.25, 3.25]) {
      expect(beatTimes.some((b) => Math.abs(b - t) < 0.06)).toBe(true);
    }
    // seções e mix recomputados
    expect(tl.sections.length).toBeGreaterThanOrEqual(1);
    const sumMix = CHANNEL_IDS.reduce((acc, c) => acc + tl.sections[0]!.mix[c], 0);
    expect(sumMix).toBeCloseTo(1, 5);
  });

  it('stem praticamente mudo (vazamento mínimo) não vira classe fantasma', () => {
    const bass = tone([[0, 4]], 80, 0.5);
    const tinyGuitar = new Float32Array(LEN);
    let seed = 7;
    for (let i = 0; i < LEN; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      tinyGuitar[i] = ((seed / 0x7fffffff) * 2 - 1) * 0.0002; // ~ -68 dB: ruído de separação
    }
    const stems: StemMap = { bass, guitar: tinyGuitar };
    const full = mixOf([bass, tinyGuitar]);
    const tl = timelineFromStems(baseTimeline(), full, stems, SR, SR);
    expect(activeFraction(tl, 0.1, 3.9, 'guiter')).toBe(0);
    expect(activeFraction(tl, 0.1, 3.9, 'piano')).toBe(0);
    expect(activeFraction(tl, 0.1, 3.9, 'basser')).toBeGreaterThan(0.9);
    const sig = signatureOf(tl);
    expect(sig.vocal).toBe(false);
    expect(sig.cls).toBe('basser');
  });
});
