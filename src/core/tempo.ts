import type { Beat } from './onsets';
import { CHANNEL_IDS, type ChannelId, type Tempo } from './types';

const RES = 100; // grade de 10 ms

/**
 * BPM e fase da grade a partir das batidas já detectadas. O jogo NÃO puxa os golpes para
 * a grade (a música manda); ela serve para subdivisões (arpejos, cascatas) e para o visual.
 */
export function estimateTempo(beats: Record<ChannelId, readonly Beat[]>, duration: number): Tempo | null {
  const n = Math.ceil(duration * RES) + 1;
  const train = new Float64Array(n);
  let count = 0;
  for (const c of CHANNEL_IDS) {
    const w = c === 'drummer' ? 2 : c === 'vox' ? 0.4 : 1; // voz canta em volta do tempo, não nele
    for (const b of beats[c]) {
      const i = Math.round(b.t * RES);
      for (let d = -2; d <= 2; d++) if (i + d >= 0 && i + d < n) train[i + d] = train[i + d]! + w * b.strength * (1 - Math.abs(d) / 3);
      count++;
    }
  }
  if (count < 12 || duration < 6) return null;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += train[i]!;
  mean /= n;
  for (let i = 0; i < n; i++) train[i] = train[i]! - mean;

  const corr = (lag: number): number => {
    let s = 0;
    const k = Math.floor(lag);
    const f = lag - k;
    for (let i = 0; i + k + 1 < n; i++) s += train[i]! * (train[i + k]! * (1 - f) + train[i + k + 1]! * f);
    return s / Math.max(1, n - k);
  };
  const zero = corr(0);
  if (zero <= 0) return null;

  // procura larga com preferência suave por ~115 BPM (resolve a dúvida dobro/metade)
  let best = 0;
  let bestScore = -Infinity;
  for (let bpm = 62; bpm <= 190; bpm += 0.5) {
    const lag = (60 / bpm) * RES;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.75, 2));
    const s = (corr(lag) + 0.7 * corr(2 * lag) + 0.5 * corr(4 * lag)) * prior;
    if (s > bestScore) {
      bestScore = s;
      best = bpm;
    }
  }
  // ajuste fino: a grade inteira (período + fase) que mais cai em cima das batidas
  const TAU = Math.PI * 2;
  let fine = best;
  let phase = 0;
  let align = -1;
  for (let bpm = best - 1.2; bpm <= best + 1.2; bpm += 0.02) {
    let re = 0;
    let im = 0;
    let w = 0;
    for (const c of CHANNEL_IDS) {
      const k = c === 'drummer' ? 2 : c === 'vox' ? 0.4 : 1;
      for (const b of beats[c]) {
        const a = (TAU * b.t * bpm) / 60;
        re += k * b.strength * Math.cos(a);
        im += k * b.strength * Math.sin(a);
        w += k * b.strength;
      }
    }
    const m = Math.hypot(re, im) / Math.max(1e-9, w);
    if (m > align) {
      align = m;
      fine = bpm;
      phase = Math.atan2(im, re) / TAU;
    }
  }
  const period = 60 / fine;
  const offset = (((phase % 1) + 1) % 1) * period;
  return {
    bpm: Math.round(fine * 100) / 100,
    offset: Math.round(offset * 1000) / 1000,
    confidence: Math.round(Math.min(1, Math.max(0, bestScore / zero)) * 100) / 100,
  };
}
