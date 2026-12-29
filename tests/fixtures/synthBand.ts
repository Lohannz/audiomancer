import type { StemKey, StemMap } from '../../src/core/stemAnalysis';
import type { ChannelId } from '../../src/core/types';

/**
 * Banda sintética com GABARITO: gera os 6 stems de uma "música" e devolve o tempo
 * exato de cada ataque. Imita o que atrapalha a leitura de stems reais:
 *  - baixo em 40–80 Hz (o período é maior que um frame de análise);
 *  - guitarra sustentada com trêmolo e voz com vibrato (variação que NÃO é batida);
 *  - vazamento entre stems, como o separador deixa (piano "fantasma", sem nenhuma nota).
 */
export const BAND_SR = 44100;
export const BAND_BPM = 112;

export interface Band {
  sr: number;
  duration: number;
  stems: Required<StemMap>;
  mix: Float32Array;
  /** Gabarito: ataques reais (s) de cada canal. */
  truth: Record<ChannelId, number[]>;
  /** Trechos (início, fim) da forma da música. */
  parts: { name: string; start: number; end: number }[];
}

function noise(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

export function renderBand(): Band {
  const sr = BAND_SR;
  const beat = 60 / BAND_BPM;
  const bar = beat * 4;
  const bars = 20;
  const duration = bars * bar + 1;
  const len = Math.ceil(duration * sr);
  const mk = (): Float32Array => new Float32Array(len);
  const dry: Record<StemKey, Float32Array> = {
    drums: mk(),
    bass: mk(),
    other: mk(),
    vocals: mk(),
    guitar: mk(),
    piano: mk(),
  };
  const truth: Record<ChannelId, number[]> = { drummer: [], basser: [], guiter: [], synth: [], vox: [], piano: [] };
  const rnd = noise(1234);

  const add = (key: StemKey, t0: number, dur: number, fn: (t: number) => number): void => {
    const out = dry[key];
    const s = Math.round(t0 * sr);
    const n = Math.min(len - s, Math.round(dur * sr));
    for (let i = 0; i < n; i++) out[s + i] = out[s + i]! + fn(i / sr);
  };
  const adsr = (t: number, dur: number, a: number, decay: number): number =>
    Math.min(1, t / a) * Math.exp(-t / decay) * Math.min(1, Math.max(0, dur - t) / 0.03);
  const TAU = Math.PI * 2;

  const kick = (t0: number, g: number): void => {
    truth.drummer.push(t0);
    let ph = 0;
    add('drums', t0, 0.25, (t) => {
      ph += (TAU * (46 + 120 * Math.exp(-t * 32))) / sr;
      return g * adsr(t, 0.25, 0.002, 0.08) * Math.sin(ph);
    });
  };
  const snare = (t0: number, g: number): void => {
    truth.drummer.push(t0);
    add('drums', t0, 0.18, (t) => g * adsr(t, 0.18, 0.001, 0.05) * (0.7 * rnd() + 0.4 * Math.sin(TAU * 185 * t)));
  };
  const hat = (t0: number, g: number): void => {
    truth.drummer.push(t0);
    let prev = 0;
    add('drums', t0, 0.06, (t) => {
      const n = rnd();
      const v = n - prev; // passa-altas simples
      prev = n;
      return g * adsr(t, 0.06, 0.001, 0.015) * v;
    });
  };
  const bass = (t0: number, dur: number, f: number, g: number): void => {
    truth.basser.push(t0);
    add('bass', t0, dur, (t) => {
      const p = TAU * f * t;
      return g * adsr(t, dur, 0.012, 0.9) * (Math.sin(p) + 0.35 * Math.sin(2 * p) + 0.12 * Math.sin(3 * p));
    });
  };
  const pluck = (key: 'guitar' | 'piano', c: 'guiter' | 'piano', t0: number, dur: number, f: number, g: number, decay: number): void => {
    truth[c].push(t0);
    add(key, t0, dur, (t) => {
      let v = 0;
      for (let h = 1; h <= 6; h++) v += (Math.sin(TAU * f * h * t) * Math.exp(-t * h * 1.4)) / h;
      return g * adsr(t, dur, 0.004, decay) * v;
    });
  };
  /** Acorde longo com trêmolo: um único ataque, volume ondulando. */
  const chord = (t0: number, dur: number, f: number, g: number): void => {
    truth.guiter.push(t0);
    add('guitar', t0, dur, (t) => {
      const trem = 1 + 0.22 * Math.sin(TAU * 5.2 * t);
      let v = 0;
      for (const r of [1, 1.26, 1.5]) for (let h = 1; h <= 4; h++) v += Math.sin(TAU * f * r * h * t) / h / 3;
      return g * trem * Math.min(1, t / 0.008) * Math.min(1, Math.max(0, dur - t) / 0.05) * v;
    });
  };
  const pad = (t0: number, dur: number, f: number, g: number): void => {
    truth.synth.push(t0);
    add('other', t0, dur, (t) => {
      const env = Math.min(1, t / 0.05) * Math.min(1, Math.max(0, dur - t) / 0.12);
      return g * env * (Math.sin(TAU * f * t) + 0.5 * Math.sin(TAU * f * 1.502 * t) + 0.25 * Math.sin(TAU * f * 2.01 * t));
    });
  };
  const sing = (t0: number, dur: number, f: number, g: number): void => {
    truth.vox.push(t0);
    let ph = 0;
    add('vocals', t0, dur, (t) => {
      const vib = Math.pow(2, (0.45 * Math.sin(TAU * 5.8 * t) * Math.min(1, t / 0.2)) / 12);
      ph += (TAU * f * vib) / sr;
      const env = Math.min(1, t / 0.028) * Math.min(1, Math.max(0, dur - t) / 0.05);
      const cons = t < 0.03 ? 0.25 * rnd() * (1 - t / 0.03) : 0;
      let v = 0;
      for (let h = 1; h <= 7; h++) v += Math.sin(h * ph) / h;
      return g * env * (0.6 * v + cons);
    });
  };

  const roots = [41.2, 49, 55, 36.7];
  const parts: Band['parts'] = [];
  const part = (name: string, from: number, to: number): boolean[] => {
    parts.push({ name, start: from * bar, end: to * bar });
    return Array.from({ length: bars }, (_, b) => b >= from && b < to);
  };
  const intro = part('intro', 0, 3);
  const verse = part('verso', 3, 9);
  const brk = part('respiro', 9, 13);
  const full = part('refrao', 13, 20);

  for (let b = 0; b < bars; b++) {
    const t0 = b * bar + 0.05;
    const root = roots[b % 4]!;
    if (intro[b]) {
      for (let e = 0; e < 8; e++) pluck('guitar', 'guiter', t0 + e * beat * 0.5, 0.5, root * 4 * [1, 1.5, 2, 2.4][e % 4]!, e % 2 ? 0.13 : 0.2, 0.22);
    }
    if (verse[b] || full[b]) {
      kick(t0, 0.55);
      kick(t0 + 2 * beat, 0.5);
      if (full[b]) kick(t0 + 2.5 * beat, 0.35);
      snare(t0 + beat, 0.4);
      snare(t0 + 3 * beat, 0.42);
      for (let e = 0; e < 8; e++) if (e % 2) hat(t0 + e * beat * 0.5, 0.1);
      const line = full[b] ? [0, 0.75, 1.5, 2, 2.75, 3.5] : [0, 1.5, 2, 3.5];
      line.forEach((p, i) => bass(t0 + p * beat, ((line[i + 1] ?? 4) - p) * beat * 0.96, root * (i % 3 === 2 ? 1.5 : 1), 0.34));
    }
    if (verse[b]) chord(t0, bar * 0.95, root * 4, 0.12);
    if (full[b]) for (let e = 0; e < 4; e++) chord(t0 + e * beat, beat * 0.8, root * 4, 0.16);
    if (brk[b]) {
      pad(t0, bar * 0.97, root * 8, 0.11);
      for (const p of [0, 1, 1.5, 2.5]) pluck('piano', 'piano', t0 + p * beat, 0.9, root * 8 * (p === 1 ? 1.5 : 1.2), 0.2, 0.35);
    }
    if (brk[b] || full[b]) {
      for (const [p, d] of [[0.5, 0.45], [1, 0.9], [2.5, 0.4], [3, 0.8]] as const) sing(t0 + p * beat, d * beat, 330 * (p > 1 ? 1.19 : 1), 0.17);
    }
  }

  // vazamento do separador: um resto da mistura em cada stem e piano "fantasma" copiando a guitarra
  const clean = mk();
  for (const k of Object.keys(dry) as StemKey[]) for (let i = 0; i < len; i++) clean[i] = clean[i]! + dry[k][i]!;
  const stems = {} as Required<StemMap>;
  for (const k of Object.keys(dry) as StemKey[]) {
    const out = mk();
    const src = dry[k];
    for (let i = 0; i < len; i++) out[i] = src[i]! + 0.015 * clean[i]! + 0.0004 * rnd();
    stems[k] = out;
  }
  for (let i = 0; i < len; i++) stems.piano[i] = stems.piano[i]! + 0.07 * dry.guitar[i]!;
  for (const c of Object.keys(truth) as ChannelId[]) truth[c].sort((a, b) => a - b);
  return { sr, duration, stems, mix: clean, truth, parts };
}

/** Reamostragem linear simples (só para os testes) da mistura para a taxa de análise. */
export function resampleTo(src: Float32Array, from: number, to: number): Float32Array {
  const out = new Float32Array(Math.floor((src.length * to) / from));
  for (let i = 0; i < out.length; i++) {
    const p = (i * from) / to;
    const k = Math.floor(p);
    const f = p - k;
    out[i] = src[k]! * (1 - f) + (src[k + 1] ?? 0) * f;
  }
  return out;
}

export interface MatchScore {
  precision: number;
  recall: number;
  f1: number;
  /** Erro médio absoluto (ms) das batidas que casaram. */
  errMs: number;
  /** Viés (ms): negativo = adiantado. */
  biasMs: number;
}

/** Casa batidas detectadas com o gabarito (uma para uma) dentro de `tol` segundos. */
export function matchBeats(found: readonly number[], truth: readonly number[], tol = 0.05): MatchScore {
  let hit = 0;
  let err = 0;
  let bias = 0;
  let i = 0;
  for (const t of truth) {
    while (i < found.length && found[i]! < t - tol) i++;
    if (i < found.length && Math.abs(found[i]! - t) <= tol) {
      hit++;
      err += Math.abs(found[i]! - t);
      bias += found[i]! - t;
      i++;
    }
  }
  const precision = found.length ? hit / found.length : truth.length ? 0 : 1;
  const recall = truth.length ? hit / truth.length : 1;
  return {
    precision,
    recall,
    f1: precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0,
    errMs: hit ? (err / hit) * 1000 : 0,
    biasMs: hit ? (bias / hit) * 1000 : 0,
  };
}
