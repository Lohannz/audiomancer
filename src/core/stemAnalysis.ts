import {
  ACTIVE_OFF,
  ACTIVE_ON,
  ANALYSIS_SAMPLE_RATE,
  detectSections,
  hysteresis,
  round3,
} from './analysis';
import { CHANNEL_IDS, type ChannelId, type Frame, type Timeline } from './types';

export type StemKey = 'drums' | 'bass' | 'other' | 'vocals' | 'guitar' | 'piano';
export type StemMap = Partial<Record<StemKey, Float32Array>>;

/** Taxa em que os stems saem do separador (Demucs/Demucs ONNX = 44,1 kHz). */
export const STEM_SAMPLE_RATE = 44100;

/**
 * De onde vem o som de cada classe depois da separação por IA (Demucs 6 stems):
 * uma classe por stem — Drummer = bateria, Basser = baixo, Guiter = guitarra,
 * Synth = other (synths/pads/outros), Vocal = voz, Piano = piano.
 * (Sem IA, a análise cai nas bandas de frequência e o Piano fica zerado.)
 */
export const CHANNEL_STEMS: Record<ChannelId, readonly StemKey[]> = {
  drummer: ['drums'],
  basser: ['bass'],
  guiter: ['guitar'],
  synth: ['other'],
  vox: ['vocals'],
  piano: ['piano'],
};

/** Stem "mudo": presença relativa abaixo disso é ruído de separação, não instrumento. */
const STEM_SILENT_REL = 0.018;

/**
 * Piso da escala de cada classe (relativo ao pico RMS da música). Sem esse piso,
 * qualquer vazamento mínimo de um stem seria esticado até 1 e a classe "fantasma"
 * se moveria — é o que fazia a guitarra reagir só ao baixo.
 */
const STEM_MIN_REL: Record<ChannelId, number> = {
  drummer: 0.055,
  basser: 0.07,
  guiter: 0.045,
  synth: 0.045,
  vox: 0.032,
  piano: 0.04,
};

/** Subida mínima da envoltória (1 frame) para contar como ataque do instrumento. */
const STEM_ONSET_MIN = 0.26;

function percentile(values: Float64Array, p: number): number {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx]!;
}

/**
 * RMS por frame: bloco `hop` (pode ser fracionário, ex.: 44100/62.5 = 705,6)
 * alinhado em tempo com a grade de frames da timeline.
 */
function blockRms(samples: Float32Array, hop: number, nFrames: number, out: Float64Array): void {
  const len = samples.length;
  for (let f = 0; f < nFrames; f++) {
    const start = Math.round(f * hop);
    const end = Math.min(len, Math.round((f + 1) * hop));
    const count = end - start;
    if (count <= 0) {
      out[f] = 0;
      continue;
    }
    let sum = 0;
    for (let i = start; i < end; i++) {
      const v = samples[i]!;
      sum += v * v;
    }
    out[f] = Math.sqrt(sum / count);
  }
}

/**
 * Monta a Timeline a partir dos stems separados por IA. Cada classe lê apenas o
 * stem do seu instrumento (com piso absoluto para stems mudos não virarem
 * fantasmas); energia/centroide e o resto do relógio continuam vindo da faixa.
 */
export function timelineFromStems(
  base: Timeline,
  fullSamples: Float32Array,
  stems: StemMap,
  fullRate = ANALYSIS_SAMPLE_RATE,
  stemRate = STEM_SAMPLE_RATE,
): Timeline {
  const fps = base.fps;
  const n = base.frames.length;
  const fullHop = fullRate / fps;
  const stemHop = stemRate / fps;

  const fullRms = new Float64Array(n);
  blockRms(fullSamples, fullHop, n, fullRms);
  const ref = Math.max(percentile(fullRms, 0.95), 1e-6);

  const rmsCache = new Map<StemKey, Float64Array | null>();
  const stemRms = (key: StemKey): Float64Array | null => {
    if (rmsCache.has(key)) return rmsCache.get(key) ?? null;
    const src = stems[key];
    let out: Float64Array | null = null;
    if (src && src.length > 0) {
      out = new Float64Array(n);
      blockRms(src, stemHop, n, out);
    }
    rmsCache.set(key, out);
    return out;
  };

  const intensity = {} as Record<ChannelId, Float64Array>;
  const onset = {} as Record<ChannelId, Float64Array>;
  const active = {} as Record<ChannelId, boolean[]>;

  for (const c of CHANNEL_IDS) {
    const rms = new Float64Array(n);
    let found = false;
    for (const key of CHANNEL_STEMS[c]) {
      const r = stemRms(key);
      if (!r) continue;
      found = true;
      for (let i = 0; i < n; i++) rms[i]! += r[i]! * r[i]!;
    }
    for (let i = 0; i < n; i++) rms[i] = Math.sqrt(rms[i]!);

    const rel = new Float64Array(n);
    for (let i = 0; i < n; i++) rel[i] = rms[i]! / ref;
    const p95 = percentile(rel, 0.95);

    const inten = new Float64Array(n);
    const on = new Float64Array(n);
    const act = new Array<boolean>(n).fill(false);
    if (!found || p95 < STEM_SILENT_REL) {
      intensity[c] = inten;
      onset[c] = on;
      active[c] = act;
      continue;
    }

    const k = Math.max(STEM_MIN_REL[c], 0.9 * p95);
    const norm = new Float64Array(n);
    for (let i = 0; i < n; i++) norm[i] = Math.min(1, Math.max(0, rel[i]! / k));

    // intensidade: ataque instantâneo + decay (igual aos canais da análise por bandas)
    let prev = 0;
    for (let i = 0; i < n; i++) {
      prev = Math.max(norm[i]!, prev * 0.6);
      inten[i] = prev;
    }

    // ataques: subida da envoltória normalizada em 1 frame, com gate de pico
    const rise = new Float64Array(n);
    for (let i = 1; i < n; i++) rise[i] = Math.max(0, norm[i]! - norm[i - 1]!);
    for (let i = 1; i < n - 1; i++) {
      const v = rise[i]!;
      if (v >= STEM_ONSET_MIN && v >= rise[i - 1]! && v > rise[i + 1]!) on[i] = round3(Math.min(1, v * 1.25));
    }

    intensity[c] = inten;
    onset[c] = on;
    active[c] = hysteresis(inten, ACTIVE_ON, ACTIVE_OFF);
  }

  const frames: Frame[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = base.frames[i]!;
    const inf = {} as Record<ChannelId, number>;
    const onf = {} as Record<ChannelId, number>;
    const act = {} as Record<ChannelId, boolean>;
    for (const c of CHANNEL_IDS) {
      inf[c] = round3(intensity[c]![i]!);
      onf[c] = round3(onset[c]![i]!);
      act[c] = active[c]![i]!;
    }
    frames[i] = { energy: b.energy, centroid: b.centroid, intensity: inf, onset: onf, active: act };
  }

  return { fps, duration: base.duration, frames, sections: detectSections(frames, base.duration, fps) };
}
