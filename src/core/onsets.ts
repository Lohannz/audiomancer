import { RealFFT } from '../ml/fft';
import { hannWindow } from './fft';
import type { ChannelId } from './types';

/**
 * Leitura rítmica de UM instrumento já isolado: acha os ataques (batidas), a força
 * de cada um e os trechos em que o instrumento está de fato "em frase".
 *
 * Por que fluxo espectral e não a subida do volume: num baixo de 41 Hz um ciclo dura
 * 24 ms, mais que um frame de 16 ms. O volume por frame sobe e desce com a própria
 * onda e parece bater sem parar. O espectro só muda quando uma nota nova entra.
 */

export interface Beat {
  /** Tempo absoluto na música (s), com precisão melhor que a do frame. */
  t: number;
  /** Força da batida 0.3..1 (1 = os ataques mais marcados do próprio instrumento). */
  strength: number;
}

export interface OnsetProfile {
  /** Faixa útil do instrumento (Hz). */
  fMin: number;
  fMax: number;
  /** Intervalo mínimo entre dois ataques (s): abaixo disso é a mesma nota. */
  refractory: number;
  /** Quanto o fluxo precisa passar da média local (fração do fluxo típico de um ataque). */
  threshold: number;
  /** Ataques abaixo desta fração do volume dos fortes do próprio stem são resto de separação. */
  gate: number;
  /** Janela (s) da comparação antes/depois que crava o instante do ataque. */
  edge: number;
}

export const ONSET_PROFILE: Record<ChannelId, OnsetProfile> = {
  drummer: { fMin: 35, fMax: 14000, refractory: 0.075, threshold: 0.12, gate: 0.012, edge: 0.01 },
  basser: { fMin: 32, fMax: 1200, refractory: 0.11, threshold: 0.26, gate: 0.08, edge: 0.03 },
  guiter: { fMin: 75, fMax: 7000, refractory: 0.1, threshold: 0.26, gate: 0.05, edge: 0.016 },
  synth: { fMin: 60, fMax: 9000, refractory: 0.12, threshold: 0.28, gate: 0.05, edge: 0.02 },
  vox: { fMin: 90, fMax: 9000, refractory: 0.14, threshold: 0.28, gate: 0.06, edge: 0.024 },
  piano: { fMin: 45, fMax: 8000, refractory: 0.09, threshold: 0.24, gate: 0.05, edge: 0.014 },
};

/** Ataque cru, antes de comparar com os outros instrumentos. */
export interface RawOnset extends Beat {
  /** Volume (RMS linear) logo depois do ataque. */
  level: number;
  /** Só o que o ataque ACRESCENTOU ao volume: uma nota longa por baixo não conta. */
  rise: number;
}

const FFT_N = 2048;
const BANDS_PER_OCTAVE = 6;
/** Frames de silêncio antes do início: música que já começa tocando tem batida em t = 0. */
const LEAD_IN = 4;

export function percentileOf(values: ArrayLike<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))]!;
}

/** Bordas (em bins) de bandas ~ sexto de oitava, com pelo menos 1 bin cada. */
function bandEdges(sr: number, fMin: number, fMax: number): Int32Array {
  const binHz = sr / FFT_N;
  const hi = Math.min(FFT_N / 2, Math.floor(Math.min(fMax, sr * 0.47) / binHz));
  const edges: number[] = [Math.max(1, Math.floor(fMin / binHz))];
  for (let f = fMin; edges[edges.length - 1]! < hi; f *= Math.pow(2, 1 / BANDS_PER_OCTAVE)) {
    const b = Math.round(f / binHz);
    if (b > edges[edges.length - 1]!) edges.push(Math.min(hi, b));
  }
  return Int32Array.from(edges);
}

/**
 * Novidade espectral: soma do que cresceu em cada banda (em log) desde ~2 frames atrás.
 * Compara com o MAIOR valor das bandas vizinhas no passado, então vibrato e bends, que só
 * empurram energia para a banda do lado, não contam como nota nova.
 */
function noveltyCurve(x: Float32Array, sr: number, hop: number, profile: OnsetProfile): Float64Array {
  const n = LEAD_IN + Math.max(1, Math.floor(x.length / hop) + 1);
  const out = new Float64Array(n);
  const edges = bandEdges(sr, profile.fMin, profile.fMax);
  const nb = edges.length - 1;
  if (nb < 2) return out;
  const rfft = new RealFFT(FFT_N);
  const win = hannWindow(FFT_N);
  const buf = new Float64Array(FFT_N);
  const re = new Float64Array(FFT_N / 2 + 1);
  const im = new Float64Array(FFT_N / 2 + 1);
  const amps = new Float32Array(n * nb);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const start = (i - LEAD_IN) * hop - FFT_N / 2; // janela CENTRADA no frame: sem viés de tempo
    let any = 0;
    for (let j = 0; j < FFT_N; j++) {
      const at = start + j;
      const s = at >= 0 && at < x.length ? x[at]! : 0; // ler fora do vetor sai do caminho rápido
      any += s * s;
      buf[j] = s * win[j]!;
    }
    if (any < 1e-9) continue; // silêncio digital: nada a transformar
    rfft.forward(buf, re, im);
    for (let b = 0; b < nb; b++) {
      let e = 0;
      const k1 = edges[b + 1]!;
      for (let k = edges[b]!; k < k1; k++) e += re[k]! * re[k]! + im[k]! * im[k]!;
      const a = Math.sqrt(e);
      amps[i * nb + b] = a;
      if (a > peak) peak = a;
    }
  }
  if (peak <= 0) return out;
  // compressão log: um ataque suave por cima de uma nota longa ainda aparece
  const g = 400 / peak;
  for (let i = 0; i < amps.length; i++) amps[i] = Math.log10(1 + g * amps[i]!);
  const lag = 2;
  for (let i = lag; i < n; i++) {
    let sum = 0;
    const cur = i * nb;
    const old = (i - lag) * nb;
    for (let b = 0; b < nb; b++) {
      let ref = amps[old + b]!;
      if (b > 0) ref = Math.max(ref, amps[old + b - 1]!);
      if (b < nb - 1) ref = Math.max(ref, amps[old + b + 1]!);
      const d = amps[cur + b]! - ref;
      if (d > 0) sum += d;
    }
    out[i] = sum / nb;
  }
  return out;
}

/** Soma acumulada da energia em blocos curtos: dá o RMS de qualquer trecho em O(1). */
export class EnergyIndex {
  private readonly acc: Float64Array;
  private readonly step: number;
  constructor(
    x: Float32Array,
    private readonly sr: number,
  ) {
    this.step = Math.max(1, Math.round(sr * 0.002));
    const n = Math.ceil(x.length / this.step);
    this.acc = new Float64Array(n + 1);
    for (let b = 0; b < n; b++) {
      let e = 0;
      const end = Math.min(x.length, (b + 1) * this.step);
      for (let i = b * this.step; i < end; i++) e += x[i]! * x[i]!;
      this.acc[b + 1] = this.acc[b]! + e;
    }
  }
  /** RMS entre dois instantes (s). */
  rms(t0: number, t1: number): number {
    const last = this.acc.length - 1;
    const a = Math.min(last, Math.max(0, Math.round((t0 * this.sr) / this.step)));
    const b = Math.min(last, Math.max(0, Math.round((t1 * this.sr) / this.step)));
    if (b <= a) return 0;
    return Math.sqrt(Math.max(0, this.acc[b]! - this.acc[a]!) / ((b - a) * this.step));
  }
}

/** Crava o ataque no ponto em que "depois" fica mais alto em relação a "antes". */
function refineTime(e: EnergyIndex, t: number, edge: number, floor: number): number {
  let best = t;
  let bestGain = -Infinity;
  for (let d = -0.036; d <= 0.0361; d += 0.002) {
    const c = t + d;
    const gain = Math.log((e.rms(c, c + edge) + floor) / (e.rms(c - edge, c) + floor)) - Math.abs(d) * 2;
    if (gain > bestGain) {
      bestGain = gain;
      best = c;
    }
  }
  // sem um degrau de volume claro (nota ligada na outra) o espectro sabe mais que o volume
  return bestGain > 0.12 ? Math.max(0, best) : t;
}

/** `override` troca partes do perfil (análise por bandas, sem stems). */
export function detectOnsets(
  x: Float32Array,
  sr: number,
  c: ChannelId,
  energy = new EnergyIndex(x, sr),
  override?: Partial<OnsetProfile>,
): RawOnset[] {
  const profile = { ...ONSET_PROFILE[c], ...override };
  const hop = Math.max(1, Math.round(sr * 0.0116));
  const fps = sr / hop;
  const nov = noveltyCurve(x, sr, hop, profile);
  const n = nov.length;

  // 1) picos locais (±35 ms) e o tamanho típico de um ataque deste stem
  const reach = Math.max(1, Math.round(0.035 * fps));
  const peaks: number[] = [];
  for (let i = 1; i < n - 1; i++) {
    const v = nov[i]!;
    if (v < 0.02) continue;
    let top = true;
    for (let j = Math.max(0, i - reach); j <= Math.min(n - 1, i + reach) && top; j++) {
      if (nov[j]! > v || (nov[j]! === v && j < i)) top = false;
    }
    if (top) peaks.push(i);
  }
  if (peaks.length === 0) return [];
  const typical = percentileOf(peaks.map((i) => nov[i]!), 0.9);

  // 2) limiar adaptativo: precisa se destacar da vizinhança (0,4 s antes, 0,1 s depois)
  const before = Math.round(0.4 * fps);
  const after = Math.round(0.1 * fps);
  const cand: { t: number; v: number; level: number }[] = [];
  for (const i of peaks) {
    const v = nov[i]!;
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - before); j <= Math.min(n - 1, i + after); j++) {
      sum += nov[j]!;
      cnt++;
    }
    if (v < sum / cnt + profile.threshold * typical) continue;
    const coarse = Math.max(0, (i - LEAD_IN) / fps);
    cand.push({ t: coarse, v, level: energy.rms(coarse, coarse + 0.09) });
  }
  if (cand.length === 0) return [];
  const loud = percentileOf(cand.map((o) => o.level), 0.9);

  // 3) refratário (fica o ataque mais forte) + piso de volume do próprio stem
  const kept: typeof cand = [];
  for (const o of cand) {
    if (o.level < profile.gate * loud) continue;
    o.t = refineTime(energy, o.t, profile.edge, loud * 0.01);
    const prev = kept[kept.length - 1];
    if (prev && o.t - prev.t < profile.refractory) {
      if (o.v > prev.v * 1.15) kept[kept.length - 1] = o;
      continue;
    }
    kept.push(o);
  }

  // 4) acento: metade "quão súbito", metade "quão alto", na escala do próprio instrumento
  const vRef = Math.max(1e-9, percentileOf(kept.map((o) => o.v), 0.85));
  const lRef = Math.max(1e-9, percentileOf(kept.map((o) => o.level), 0.85));
  return kept.map((o) => {
    const mark = 0.5 * Math.min(1, o.v / vRef) + 0.5 * Math.min(1, o.level / lRef);
    const was = energy.rms(o.t - 0.05, o.t - 0.004);
    const now = energy.rms(o.t, o.t + 0.05);
    const rise = Math.sqrt(Math.max(0, now * now - was * was));
    return { t: o.t, level: o.level, rise, strength: Math.round((0.3 + 0.7 * mark * mark) * 1000) / 1000 };
  });
}

// ---------- frases: quando o canal está "em cena" ----------

export const PHRASE = {
  /** Notas mais afastadas que isso (s) começam outra frase; nas densas o corte cai para 3 intervalos. */
  maxGap: 2.2,
  minGap: 0.9,
  /** Depois do último ataque o canal segue vivo enquanto a nota soa, até este teto (s). */
  sustain: 2.6,
  /** ...e pelo menos este tempo, para uma batida seca não piscar. */
  hold: 0.35,
  /** Uma nota sozinha só abre frase se for marcada ou se durar (acorde longo de pad). */
  soloStrength: 0.5,
  soloLength: 0.7,
};

/**
 * Trechos [início, fim) em que o instrumento está em frase. "Ativo" passa a significar
 * "há notas acontecendo aqui", e não "há som aqui": um acorde parado ou um resto de
 * vazamento não mantêm o canal aceso, e dentro de um groove ele não pisca entre batidas
 * (piscar congelava o inimigo no meio do aviso e atrasava o golpe).
 */
export function phrasesOf(beats: readonly Beat[], sounding: (t: number) => boolean, duration: number): [number, number][] {
  if (beats.length === 0) return [];
  const gaps: number[] = [];
  for (let i = 1; i < beats.length; i++) gaps.push(beats[i]!.t - beats[i - 1]!.t);
  const cut = Math.min(PHRASE.maxGap, Math.max(PHRASE.minGap, 3 * percentileOf(gaps, 0.5)));
  const out: [number, number][] = [];
  let first = 0;
  for (let i = 1; i <= beats.length; i++) {
    if (i < beats.length && beats[i]!.t - beats[i - 1]!.t <= cut) continue;
    const last = beats[i - 1]!;
    const limit = Math.min(duration, (beats[i]?.t ?? duration) - 0.02, last.t + PHRASE.sustain);
    let end = Math.min(limit, last.t + PHRASE.hold);
    while (end < limit && sounding(end)) end += 0.02;
    if (i - first > 1 || last.strength >= PHRASE.soloStrength || end - last.t >= PHRASE.soloLength) {
      out.push([beats[first]!.t, Math.max(end, last.t + 0.05)]);
    }
    first = i;
  }
  return out;
}
