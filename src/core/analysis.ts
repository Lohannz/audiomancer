import { hannWindow, magnitudeSpectrum } from './fft';
import { EnergyIndex, detectOnsets, phrasesOf, type Beat } from './onsets';
import { estimateTempo } from './tempo';
import { CHANNEL_IDS, type ChannelId, type Frame, type Section, type Timeline } from './types';

/** Taxa de análise/padrão do jogo. Decode e faixa demo são gerados nesta taxa. */
export const ANALYSIS_SAMPLE_RATE = 32000;
const FFT_SIZE = 2048;
const HOP = 512;
export const ANALYSIS_FPS = ANALYSIS_SAMPLE_RATE / HOP; // 62.5

export const BANDS: Record<'basser' | 'guiter' | 'synth' | 'vox', readonly [number, number]> = {
  basser: [30, 200],
  guiter: [250, 800],
  synth: [800, 2500],
  vox: [2500, 9000],
};

/** Abaixo desta intensidade a banda já não "soa" (fecha a frase do canal). */
const SOUNDING_MIN = 0.14;
/** Corpo mínimo ~100 ms depois do ataque para ser nota da faixa, e não respingo de percussão. */
const NOTE_BODY_MIN = 0.25;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx]!;
}

function normalize(raw: Float64Array, p = 0.95): Float64Array {
  const max = percentile(Array.from(raw), p);
  const out = new Float64Array(raw.length);
  const denom = Math.max(max, 1e-9);
  for (let i = 0; i < raw.length; i++) out[i] = Math.min(1, Math.max(0, raw[i]! / denom));
  return out;
}

function smoothCentered(values: Float64Array, radius: number): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += values[j]!;
      n++;
    }
    out[i] = sum / Math.max(1, n);
  }
  return out;
}

/**
 * Analisa o áudio inteiro (mono, em ANALYSIS_SAMPLE_RATE) numa Timeline.
 * Passada única, offline, determinística. Sem DOM/Web Audio.
 * `bands: false` pula a leitura dos canais por frequência, que os stems vão substituir de qualquer jeito.
 */
export function analyzeAudio(samples: Float32Array, sampleRate: number, duration?: number, bands = true): Timeline {
  const sr = sampleRate;
  const dur = duration ?? samples.length / sr;
  const fps = sr / HOP;
  const frameCount = Math.max(1, Math.floor(dur * fps) + 1);
  const binHz = sr / FFT_SIZE;
  const half = FFT_SIZE >> 1;
  const window = hannWindow(FFT_SIZE);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const mag = new Float64Array(half + 1);

  const bandNames = ['basser', 'guiter', 'synth', 'vox'] as const;
  const bandBins = bandNames.map((name) => {
    const [lo, hi] = BANDS[name];
    return {
      name,
      lo: Math.max(1, Math.ceil(lo / binHz)),
      hi: Math.min(half, Math.floor(hi / binHz)),
    };
  });

  const rawRms = new Float64Array(frameCount);
  const rawCentroid = new Float64Array(frameCount);
  const rawAmp: Record<string, Float64Array> = {};
  for (const name of bandNames) {
    rawAmp[name] = new Float64Array(frameCount);
  }

  for (let i = 0; i < frameCount; i++) {
    // janela centrada no frame: começar em i*HOP adiantava tudo em ~32 ms
    const start = i * HOP - half;
    // RMS sem janela (energia real), janela avança HOP
    let sumSq = 0;
    let count = 0;
    for (let j = 0; j < FFT_SIZE; j++) {
      const idx = start + j;
      if (idx < 0) continue;
      if (idx >= samples.length) break;
      const s = samples[idx]!;
      sumSq += s * s;
      count++;
    }
    rawRms[i] = Math.sqrt(sumSq / Math.max(1, count));

    magnitudeSpectrum(samples, start, FFT_SIZE, window, re, im, mag);

    let centroidNum = 0;
    let centroidDen = 0;
    for (let k = 1; k <= half; k++) {
      const m = mag[k]!;
      const f = k * binHz;
      centroidNum += f * m;
      centroidDen += m;
    }
    rawCentroid[i] = Math.min(1, Math.max(0, centroidDen > 1e-9 ? centroidNum / centroidDen / (sr / 2) : 0));
    for (const band of bandBins) {
      let amp = 0;
      for (let k = band.lo; k <= band.hi; k++) {
        const m = mag[k]!;
        amp += m * m;
      }
      rawAmp[band.name]![i] = Math.sqrt(amp);
    }
  }

  // Energia geral: RMS normalizado + suavização (~0.35 s)
  const energy = smoothCentered(normalize(rawRms, 0.95), Math.round(0.35 * fps));
  // Brilho: centroide levemente suavizado
  const centroid = smoothCentered(normalize(rawCentroid, 0.98), 2);

  // Canais sem IA: cada "instrumento" é uma faixa de frequência da mistura. As batidas usam o
  // mesmo detector dos stems (onsets.ts), restrito à faixa; o Piano não tem faixa própria.
  const intensity = {} as Record<ChannelId, Float64Array>;
  const beats: Record<ChannelId, Beat[]> = { drummer: [], basser: [], guiter: [], synth: [], vox: [], piano: [] };
  const active = {} as Record<ChannelId, Uint8Array>;
  const onset = {} as Record<ChannelId, Float64Array>;
  const energyIndex = new EnergyIndex(bands ? samples : samples.subarray(0, 0), sr);
  for (const c of CHANNEL_IDS) {
    const inten = new Float64Array(frameCount);
    intensity[c] = inten;
    active[c] = new Uint8Array(frameCount);
    onset[c] = new Float64Array(frameCount);
    if (c === 'piano' || !bands) continue;
    // na mistura, bateria = ataque de banda LARGA: acima dos graves e com limiar alto,
    // para nota de baixo não contar
    const range = c === 'drummer' ? { fMin: 140, threshold: 0.55, gate: 0.05 } : { fMin: BANDS[c][0], fMax: BANDS[c][1] };
    beats[c] = detectOnsets(samples, sr, c, energyIndex, range).map(({ t, strength }) => ({ t, strength }));
    if (c === 'drummer') {
      // bateria não tem faixa: a intensidade é o rastro das próprias batidas
      for (const b of beats[c]) {
        const i = Math.min(frameCount - 1, Math.round(b.t * fps));
        inten[i] = Math.max(inten[i]!, b.strength);
      }
      for (let i = 1; i < frameCount; i++) inten[i] = Math.max(inten[i]!, inten[i - 1]! * 0.86);
    } else {
      const amp = normalize(rawAmp[c]!, 0.95);
      let prev = 0;
      for (let i = 0; i < frameCount; i++) {
        prev = Math.max(amp[i]!, prev * 0.6);
        inten[i] = prev;
      }
      // na mistura não há como saber de quem é o ataque: percussão espirra em todas as faixas, mas
      // morre em ~100 ms. Só vale se a faixa continuar soando depois disso
      const settle = Math.round(0.096 * fps);
      beats[c] = beats[c].filter((b) => inten[Math.min(frameCount - 1, Math.round(b.t * fps) + settle)]! > NOTE_BODY_MIN);
    }
    for (const b of beats[c]) {
      const i = Math.min(frameCount - 1, Math.round(b.t * fps));
      onset[c][i] = Math.max(onset[c][i]!, b.strength);
    }
    const sounding = (t: number): boolean => inten[Math.min(frameCount - 1, Math.round(t * fps))]! > SOUNDING_MIN;
    for (const [t0, t1] of phrasesOf(beats[c], sounding, dur)) {
      const end = Math.min(frameCount - 1, Math.round(t1 * fps));
      for (let i = Math.round(t0 * fps); i <= end; i++) active[c][i] = 1;
    }
  }

  const frames: Frame[] = new Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const inf: Record<ChannelId, number> = {} as Record<ChannelId, number>;
    const onf: Record<ChannelId, number> = {} as Record<ChannelId, number>;
    const act: Record<ChannelId, boolean> = {} as Record<ChannelId, boolean>;
    for (const c of CHANNEL_IDS) {
      inf[c] = round3(intensity[c]![i]!);
      onf[c] = round3(onset[c]![i]!);
      act[c] = active[c]![i] === 1;
    }
    frames[i] = {
      energy: round3(energy[i]!),
      centroid: round3(centroid[i]!),
      intensity: inf,
      onset: onf,
      active: act,
    };
  }

  const sections = detectSections(frames, dur, fps, beats);
  return { fps, duration: dur, frames, sections, beats, tempo: estimateTempo(beats, dur) };
}

export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * A novidade é medida em blocos de 1 s, então a fronteira sai arredondada ao segundo. Aqui ela
 * vai para a batida (de qualquer canal) onde o "antes" e o "depois" mais diferem: a sala ou a
 * fase troca junto com a música.
 */
function snapBoundary(frames: Frame[], fps: number, approx: number, beats: readonly number[]): number {
  const span = Math.round(1.2 * fps);
  const contrast = (t: number): number => {
    const i = Math.round(t * fps);
    let dist = 0;
    for (let d = -1; d < CHANNEL_IDS.length; d++) {
      let a = 0;
      let b = 0;
      for (let j = 1; j <= span; j++) {
        const before = frames[Math.max(0, i - j)]!;
        const after = frames[Math.min(frames.length - 1, i + j)]!;
        a += d < 0 ? before.energy : before.intensity[CHANNEL_IDS[d]!] * 0.7;
        b += d < 0 ? after.energy : after.intensity[CHANNEL_IDS[d]!] * 0.7;
      }
      dist += ((a - b) / span) ** 2;
    }
    return dist;
  };
  let best = approx;
  let bestDist = contrast(approx);
  for (const t of beats) {
    if (Math.abs(t - approx) > 1) continue;
    const dist = contrast(t);
    if (dist > bestDist) {
      bestDist = dist;
      best = t;
    }
  }
  return best;
}

export function detectSections(
  frames: Frame[],
  duration: number,
  fps: number,
  beats?: Record<ChannelId, readonly Beat[]>,
): Section[] {
  const blockDur = 1;
  const blockCount = Math.max(1, Math.floor(duration / blockDur));
  const dims = 1 + CHANNEL_IDS.length;
  const feats: number[][] = [];
  for (let b = 0; b < blockCount; b++) {
    const from = Math.floor(b * blockDur * fps);
    const to = Math.min(frames.length, Math.floor((b + 1) * blockDur * fps));
    const vec = new Array<number>(dims).fill(0);
    let n = 0;
    for (let i = from; i < to; i++) {
      const f = frames[i]!;
      vec[0] = vec[0]! + f.energy;
      for (let c = 0; c < CHANNEL_IDS.length; c++) {
        vec[c + 1] = vec[c + 1]! + f.intensity[CHANNEL_IDS[c]!] * 0.7;
      }
      n++;
    }
    for (let d = 0; d < dims; d++) vec[d] = vec[d]! / Math.max(1, n);
    feats.push(vec);
  }

  const win = 4;
  const minSection = 5;
  const endMargin = 4;
  // música longa tem mais partes; o teto evita dezenas de salas
  const maxBoundaries = Math.min(10, Math.max(7, Math.round(duration / 30)));
  const novelty = new Array<number>(blockCount).fill(0);
  for (let b = win; b <= blockCount - win; b++) {
    let dist = 0;
    for (let d = 0; d < dims; d++) {
      let a = 0;
      let c = 0;
      for (let j = 0; j < win; j++) {
        a += feats[b - 1 - j]![d]!;
        c += feats[b + j]![d]!;
      }
      const diff = a / win - c / win;
      dist += diff * diff;
    }
    novelty[b] = Math.sqrt(dist);
  }
  const nz = novelty.filter((_, i) => i >= win && i <= blockCount - win);
  const mean = nz.reduce((a, b) => a + b, 0) / Math.max(1, nz.length);
  const std = Math.sqrt(nz.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, nz.length));
  const threshold = Math.max(0.06, mean + 0.15 * std);

  const candidates: { b: number; v: number }[] = [];
  for (let b = win; b <= blockCount - win; b++) {
    const v = novelty[b]!;
    if (v < threshold) continue;
    let isPeak = true;
    for (let j = -2; j <= 2; j++) {
      if (j !== 0 && (novelty[b + j] ?? 0) > v) isPeak = false;
    }
    if (isPeak) candidates.push({ b, v });
  }
  candidates.sort((x, y) => y.v - x.v);
  const chosen: number[] = [];
  for (const cand of candidates) {
    if (chosen.length >= maxBoundaries) break;
    if (cand.b < minSection || blockCount - cand.b < endMargin) continue;
    if (chosen.every((c) => Math.abs(c - cand.b) >= minSection)) chosen.push(cand.b);
  }
  chosen.sort((a, b) => a - b);
  const beatTimes = beats ? CHANNEL_IDS.flatMap((c) => beats[c].map((b) => b.t)) : [];
  const bounds = [0, ...chosen.map((b) => snapBoundary(frames, fps, b * blockDur, beatTimes)), duration];

  // Energias médias primeiro, para rotular por comparação com o auge da música
  const summaries: { start: number; end: number; energy: number; mix: Record<ChannelId, number> }[] = [];
  for (let s = 0; s < bounds.length - 1; s++) {
    const start = bounds[s]!;
    const end = bounds[s + 1]!;
    const from = Math.min(frames.length - 1, Math.floor(start * fps));
    const to = Math.min(frames.length, Math.floor(end * fps));
    const sum: Record<ChannelId, number> = {
      drummer: 0,
      basser: 0,
      guiter: 0,
      synth: 0,
      vox: 0,
      piano: 0,
    };
    let e = 0;
    let n = 0;
    for (let i = from; i < to; i++) {
      const f = frames[i]!;
      e += f.energy;
      for (const c of CHANNEL_IDS) sum[c] += f.intensity[c];
      n++;
    }
    n = Math.max(1, n);
    const energy = e / n;
    const total = CHANNEL_IDS.reduce((acc, c) => acc + sum[c] / n, 0);
    const mix: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    for (const c of CHANNEL_IDS) mix[c] = total > 1e-9 ? sum[c] / n / total : 1 / CHANNEL_IDS.length;
    summaries.push({ start, end, energy, mix });
  }
  const maxEnergy = Math.max(...summaries.map((s) => s.energy), 1e-9);
  const peakIdx = summaries.reduce((best, s, i) => (s.energy > (summaries[best]?.energy ?? 0) ? i : best), 0);
  const sections: Section[] = summaries.map((s, i) => {
    const ratio = s.energy / maxEnergy;
    const label: Section['label'] =
      ratio < 0.5 ? 'respiro' : ratio < 0.75 ? 'pulso' : ratio < 0.97 ? 'ataque' : 'climax';
    return {
      start: s.start,
      end: s.end,
      label: i === peakIdx ? 'climax' : label,
      energy: round3(s.energy),
      mix: s.mix,
    };
  });
  return sections;
}

export function frameIndexAt(timeline: Timeline, time: number): number {
  const idx = Math.round(time * timeline.fps);
  return Math.min(timeline.frames.length - 1, Math.max(0, idx));
}

export function frameAt(timeline: Timeline, time: number): Frame {
  return timeline.frames[frameIndexAt(timeline, time)]!;
}

export function sectionAt(timeline: Timeline, time: number): Section {
  const sections = timeline.sections;
  for (const s of sections) {
    if (time >= s.start && time < s.end) return s;
  }
  return time < 0 ? sections[0]! : sections[sections.length - 1]!;
}

/** Classe "assinatura" da música: a mais característica (e a mais forte no jogo). */
export interface SignatureInfo {
  cls: ChannelId;
  /** A música tem voz/vocal sintetizado em destaque? */
  vocal: boolean;
  /** 0..1: fração da música com o canal vocal ativo. */
  vocalPresence: number;
  /** Pontuação de presença de cada canal (0..~1.4). */
  scores: Record<ChannelId, number>;
}

const SIGNATURE_CACHE = new WeakMap<Timeline, SignatureInfo>();

/**
 * Descobre qual instrumento/classe é a cara da música.
 * Regra especial: se o canal Vocal (voz sintetizada) aparece de forma
 * sustentada por boa parte da faixa, ele é a assinatura — e vira a classe
 * mais forte do jogo. Senão, vale o canal com maior presença combinada
 * (fração ativa + intensidade média + peso no mix das seções).
 */
export function signatureOf(timeline: Timeline): SignatureInfo {
  const cached = SIGNATURE_CACHE.get(timeline);
  if (cached) return cached;
  const frames = timeline.frames;
  const n = Math.max(1, frames.length);
  const activeCount: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  const sumInt: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  for (const f of frames) {
    for (const c of CHANNEL_IDS) {
      if (f.active[c]) activeCount[c]++;
      sumInt[c] += f.intensity[c];
    }
  }
  const mixSum: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  let totalDur = 0;
  for (const s of timeline.sections) {
    const d = Math.max(0, s.end - s.start);
    totalDur += d;
    for (const c of CHANNEL_IDS) mixSum[c] += s.mix[c] * d;
  }
  const mixAvg: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  for (const c of CHANNEL_IDS) mixAvg[c] = totalDur > 1e-9 ? mixSum[c] / totalDur : 1 / CHANNEL_IDS.length;

  const scores: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  for (const c of CHANNEL_IDS) {
    const activeFrac = activeCount[c] / n;
    const avgInt = sumInt[c] / n;
    scores[c] = activeFrac * 0.45 + avgInt * 0.35 + mixAvg[c] * 0.6;
  }

  // voz sintetizada em destaque: presente (ativa) em pelo menos ~1/3 da música
  // e com corpo suficiente para não ser só chiado/transiente
  const vocalPresence = activeCount.vox / n;
  const vocalAvg = sumInt.vox / n;
  const vocal = vocalPresence >= 0.32 && vocalAvg >= 0.18;

  let cls: ChannelId = CHANNEL_IDS[0]!;
  if (vocal) {
    cls = 'vox';
  } else {
    let best = -Infinity;
    for (const c of CHANNEL_IDS) {
      if (scores[c] > best) {
        best = scores[c];
        cls = c;
      }
    }
  }
  const info: SignatureInfo = { cls, vocal, vocalPresence, scores };
  SIGNATURE_CACHE.set(timeline, info);
  return info;
}
