import { describe, expect, it } from 'vitest';
import { MusicClock } from '../src/core/musicClock';
import { RhythmReader, noteRun, subdivision } from '../src/core/rhythm';
import type { Beat } from '../src/core/onsets';
import type { Timeline } from '../src/core/types';

const DT = 1 / 60;

/** Som que anda em blocos de 10 ms (como o AudioContext) visto por quadros irregulares. */
function play(clock: MusicClock, frames: number[], opts: { start?: number; rate?: number } = {}): { time: number; jumped: boolean; heard: number }[] {
  const out: { time: number; jumped: boolean; heard: number }[] = [];
  let real = opts.start ?? 0;
  for (const f of frames) {
    real += f * (opts.rate ?? 1);
    const heard = Math.floor(real / 0.01) * 0.01;
    for (let n = clock.advance(heard, f); n > 0; n--) out.push({ ...clock.step(), heard });
  }
  return out;
}

describe('relógio musical', () => {
  it('cada passo avança exatamente 1/60 s e fica a poucos ms do som, com quadros irregulares', () => {
    const clock = new MusicClock(DT, 0);
    const frames = Array.from({ length: 1200 }, (_, i) => [0.0167, 0.0121, 0.0249, 0.0083][i % 4]!);
    const steps = play(clock, frames);
    expect(steps.some((s) => s.jumped)).toBe(false);
    for (let i = 1; i < steps.length; i++) expect(steps[i]!.time - steps[i - 1]!.time).toBeCloseTo(DT, 9);
    for (const s of steps.slice(60)) expect(Math.abs(s.time - s.heard)).toBeLessThan(0.03);
  });

  it('não deriva quando o relógio da placa de som anda um pouco diferente do relógio da tela', () => {
    const clock = new MusicClock(DT, 0);
    const steps = play(clock, new Array<number>(60 * 120).fill(1 / 60), { rate: 1.002 });
    const last = steps[steps.length - 1]!;
    expect(Math.abs(last.time - last.heard)).toBeLessThan(0.03);
    expect(steps.some((s) => s.jumped)).toBe(false);
  });

  it('dobra a posição no loop sem perder nem repetir passo', () => {
    const clock = new MusicClock(DT, 2);
    const steps = play(clock, new Array<number>(600).fill(1 / 60));
    let wraps = 0;
    for (let i = 1; i < steps.length; i++) {
      const d = steps[i]!.time - steps[i - 1]!.time;
      if (d < 0) wraps++;
      expect(d < 0 ? d + 2 : d).toBeCloseTo(DT, 9);
      expect(steps[i]!.time).toBeLessThan(2);
    }
    expect(wraps).toBe(4);
  });

  it('pausa não anda; travada longa pula junto com o som e avisa', () => {
    const clock = new MusicClock(DT, 0);
    play(clock, new Array<number>(60).fill(1 / 60));
    const before = clock.position;
    expect(clock.advance(before, 0)).toBeLessThanOrEqual(1);
    const n = clock.advance(before + 3, 0.1);
    expect(n).toBe(1);
    const s = clock.step();
    expect(s.jumped).toBe(true);
    expect(s.time).toBeCloseTo(before + 3, 2);
  });
});

describe('leitura das batidas', () => {
  const beats: Beat[] = [0, 0.5, 1, 1.5].map((t) => ({ t, strength: 0.6 }));
  const only = (c: string) => (c === 'drummer' ? beats : []);

  it('cada batida toca uma única vez por volta, inclusive a do instante zero', () => {
    const r = new RhythmReader();
    const count = new Map<number, number>();
    let prev = 0;
    for (let i = 1; i <= 60 * 6; i++) {
      const now = (i * DT) % 2;
      for (const b of r.read(only, 2, prev, now, 1).fresh.drummer) count.set(b.t, (count.get(b.t) ?? 0) + 1);
      prev = now;
    }
    expect(count.get(0.5)).toBe(3);
    expect(count.get(1.5)).toBe(3);
    expect(count.get(0)).toBe(3); // três voltas completas passam três vezes pelo zero
  });

  it('enxerga o começo do loop seguinte', () => {
    const up = new RhythmReader().read(only, 2, 1.58, 1.6, 1).upcoming.drummer;
    expect(up.map((u) => Math.round(u.in * 100) / 100)).toEqual([0.4, 0.9]);
  });

  it('golpes múltiplos caem só em notas reais: seguem a corrida ou saem juntos como acorde', () => {
    const tl = {
      duration: 10,
      tempo: { bpm: 120, offset: 0, confidence: 1 },
      beats: { drummer: [], basser: [], guiter: [], vox: [], piano: [], synth: [1, 1.2, 1.38, 3].map((t) => ({ t, strength: 0.7 })) },
    } as unknown as Timeline;
    const run = noteRun(tl, 'synth', { t: 1, strength: 0.7 }, 4).map((v) => Math.round(v * 1000) / 1000);
    expect(run).toEqual([0, 0, 0.2, 0.38]);
    expect(noteRun(tl, 'synth', { t: 3, strength: 0.7 }, 3)).toEqual([0, 0, 0]);
    expect(subdivision(tl, 0.05)).toBeCloseTo(0.0625, 6);
  });
});
