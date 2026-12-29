import type { Beat } from './onsets';
import { CHANNEL_IDS, type ChannelId, type Timeline } from './types';

/** Consulta às batidas da música em tempo real: o que tocou neste passo e o que vem aí. */

const FRAME_BEATS = new WeakMap<Timeline, Record<ChannelId, Beat[]>>();

export function perChannel<T>(make: () => T): Record<ChannelId, T> {
  return { drummer: make(), basser: make(), guiter: make(), synth: make(), vox: make(), piano: make() };
}

/** Batidas de cada canal: as exatas da análise ou, sem elas, os picos de onset dos frames. */
export function beatsOf(timeline: Timeline, c: ChannelId): Beat[] {
  if (timeline.beats) return timeline.beats[c];
  let cache = FRAME_BEATS.get(timeline);
  if (!cache) {
    cache = perChannel<Beat[]>(() => []);
    const frames = timeline.frames;
    for (let i = 0; i < frames.length; i++) {
      for (const ch of CHANNEL_IDS) {
        const v = frames[i]!.onset[ch];
        if (v > 0.24) cache[ch].push({ t: i / timeline.fps, strength: v });
      }
    }
    FRAME_BEATS.set(timeline, cache);
  }
  return cache[c];
}

/** Índice da primeira batida depois de `t` (busca binária). */
export function firstAfter(beats: readonly Beat[], t: number): number {
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (beats[m]!.t > t) hi = m;
    else lo = m + 1;
  }
  return lo;
}

export interface UpcomingBeat {
  beat: Beat;
  /** Quanto falta (s) a partir de agora, já considerando a volta do loop. */
  in: number;
  strength: number;
}

export interface RhythmStep {
  /** Batidas que tocaram neste passo, por canal. */
  fresh: Record<ChannelId, Beat[]>;
  /** Próximas batidas em ordem (inclui o começo do loop seguinte). */
  upcoming: Record<ChannelId, UpcomingBeat[]>;
}

const EPS = 1e-6;

/**
 * Lê o ritmo de um passo reaproveitando as mesmas listas: roda 60 vezes por segundo e
 * não pode alocar nem percorrer a música inteira. O resultado vale até a próxima leitura.
 */
export class RhythmReader {
  private readonly out: RhythmStep = {
    fresh: perChannel<Beat[]>(() => []),
    upcoming: perChannel<UpcomingBeat[]>(() => []),
  };
  private readonly pool = perChannel<UpcomingBeat[]>(() => []);

  read(beatsFor: (c: ChannelId) => readonly Beat[], duration: number, prev: number, now: number, ahead: number): RhythmStep {
    const wrapped = now < prev - EPS;
    for (const c of CHANNEL_IDS) {
      const beats = beatsFor(c);
      const fresh = this.out.fresh[c];
      const up = this.out.upcoming[c];
      fresh.length = 0;
      up.length = 0;
      const next = firstAfter(beats, now + EPS);
      if (wrapped) {
        for (let i = firstAfter(beats, prev + EPS); i < beats.length; i++) fresh.push(beats[i]!);
        for (let i = 0; i < next; i++) fresh.push(beats[i]!);
      } else {
        for (let i = firstAfter(beats, prev + EPS); i < next; i++) fresh.push(beats[i]!);
      }
      for (let i = next; i < beats.length; i++) {
        const b = beats[i]!;
        if (b.t - now > ahead || b.t >= duration - 1e-4) break;
        this.push(c, up, b, b.t - now);
      }
      const rest = duration - now;
      for (let i = 0; i < beats.length && rest + beats[i]!.t <= ahead; i++) this.push(c, up, beats[i]!, rest + beats[i]!.t);
    }
    return this.out;
  }

  private push(c: ChannelId, up: UpcomingBeat[], beat: Beat, wait: number): void {
    const pool = this.pool[c];
    let u = pool[up.length];
    if (!u) {
      u = { beat, in: wait, strength: beat.strength };
      pool.push(u);
    } else {
      u.beat = beat;
      u.in = wait;
      u.strength = beat.strength;
    }
    up.push(u);
  }
}

/** Força da batida mais marcada do canal em (prev, now], ou 0. */
export function strikeAt(timeline: Timeline, c: ChannelId, prev: number, now: number): number {
  const beats = beatsOf(timeline, c);
  let best = 0;
  for (let i = firstAfter(beats, now + EPS) - 1; i >= 0 && beats[i]!.t > prev + EPS; i--) best = Math.max(best, beats[i]!.strength);
  return best;
}

/** Brilho 0..1 que nasce na batida e some em ~0,3 s: é o pulso do canal no HUD e no cenário. */
export function pulseAt(timeline: Timeline, c: ChannelId, t: number): number {
  const beats = beatsOf(timeline, c);
  const last = beats[firstAfter(beats, t) - 1];
  return last ? last.strength * Math.exp((last.t - t) / 0.11) : 0;
}

/** Duração de um tempo (s); sem andamento confiável vale 120 BPM. */
export function beatPeriod(timeline: Timeline): number {
  return timeline.tempo ? 60 / timeline.tempo.bpm : 0.5;
}

/** Subdivisão do andamento (1/4, 1/2 de tempo…) mais próxima da faixa [lo, 2·lo). */
export function subdivision(timeline: Timeline, lo: number): number {
  let d = beatPeriod(timeline);
  while (d >= lo * 2) d /= 2;
  while (d < lo) d *= 2;
  return d;
}

/**
 * Atrasos (s) de `n` golpes a partir de uma batida, SEMPRE em cima de notas que o instrumento
 * toca: se ele corre, os golpes se repartem pela corrida; se tocou uma nota só, saem juntos,
 * como um acorde. Nunca inventa nota para preencher.
 */
export function noteRun(timeline: Timeline, c: ChannelId, from: Beat, n: number): number[] {
  const beats = beatsOf(timeline, c);
  const notes = [0];
  let at = from.t;
  for (let i = firstAfter(beats, from.t + EPS); i < beats.length && notes.length < n; i++) {
    const gap = beats[i]!.t - at;
    if (gap < 0.09) continue; // colada demais para ler como golpe separado
    if (gap > 0.28) break;
    at = beats[i]!.t;
    notes.push(at - from.t);
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) out.push(notes[Math.floor((k * notes.length) / n)]!);
  return out;
}
