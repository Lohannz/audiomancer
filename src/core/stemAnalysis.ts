import { ANALYSIS_SAMPLE_RATE, detectSections, round3 } from './analysis';
import { EnergyIndex, detectOnsets, percentileOf, phrasesOf, type Beat, type RawOnset } from './onsets';
import { estimateTempo } from './tempo';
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

/** Stem "mudo": presença relativa à música abaixo disso é ruído de separação, não instrumento. */
const STEM_SILENT_REL = 0.018;

/**
 * Piso da escala de cada classe (relativo ao pico RMS da música). Sem esse piso,
 * qualquer vazamento mínimo de um stem seria esticado até 1 e viraria uma classe "fantasma".
 */
const STEM_MIN_REL: Record<ChannelId, number> = {
  drummer: 0.055,
  basser: 0.07,
  guiter: 0.045,
  synth: 0.045,
  vox: 0.032,
  piano: 0.04,
};

/**
 * Vazamento: um ataque que coincide com o de outro stem MUITO mais alto é o eco desse
 * outro no separador. ~20 dB de diferença; instrumentos de verdade tocando juntos numa
 * mixagem raramente se afastam tanto.
 */
const LEAK_RATIO = 0.1;
const LEAK_WINDOW = 0.045;
/** Se sobrou menos que isso depois de tirar os ecos, o stem inteiro era vazamento. */
const MIN_BEATS = 3;

/** Abaixo desta fração do volume típico do próprio canal a nota já não "soa". */
const SOUNDING_REL = 0.16;
/** Canal enterrado na mixagem (média de 2 s): não é ele que o ouvinte está seguindo. */
const BURIED_REL = 0.05;

function nearestIndex(list: readonly Beat[], t: number): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (list[m]!.t < t) lo = m + 1;
    else hi = m;
  }
  if (lo > 0 && Math.abs(list[lo - 1]!.t - t) < Math.abs((list[lo]?.t ?? Infinity) - t)) return lo - 1;
  return lo;
}

/** Tira de cada canal os ataques que são só o eco de um stem bem mais alto. */
function dropLeaks(raw: Record<ChannelId, RawOnset[]>): Record<ChannelId, RawOnset[]> {
  const out = {} as Record<ChannelId, RawOnset[]>;
  for (const c of CHANNEL_IDS) {
    const own = raw[c].filter((o) => {
      for (const d of CHANNEL_IDS) {
        if (d === c || raw[d].length === 0) continue;
        const near = raw[d][nearestIndex(raw[d], o.t)]!;
        if (Math.abs(near.t - o.t) <= LEAK_WINDOW && o.rise < near.rise * LEAK_RATIO) return false;
      }
      return true;
    });
    out[c] = own.length < MIN_BEATS && own.length < raw[c].length ? [] : own;
  }
  return out;
}

/**
 * Monta a Timeline a partir dos stems separados por IA. Cada classe lê apenas o stem do
 * seu instrumento: batidas por fluxo espectral (onsets.ts), intensidade pela envoltória e
 * "ativo" por frases. Energia e brilho gerais continuam vindo da faixa inteira.
 * `ready` traz ataques já detectados (em paralelo, por analysisClient.ts); o que faltar é lido aqui.
 */
export function timelineFromStems(
  base: Timeline,
  fullSamples: Float32Array,
  stems: StemMap,
  fullRate = ANALYSIS_SAMPLE_RATE,
  stemRate = STEM_SAMPLE_RATE,
  ready: Partial<Record<ChannelId, RawOnset[]>> = {},
): Timeline {
  const fps = base.fps;
  const n = base.frames.length;
  const full = new EnergyIndex(fullSamples, fullRate);
  const fullRms = new Float64Array(n);
  for (let i = 0; i < n; i++) fullRms[i] = full.rms(i / fps - 0.024, i / fps + 0.024);
  const ref = Math.max(percentileOf(fullRms, 0.95), 1e-6);

  const raw = {} as Record<ChannelId, RawOnset[]>;
  const level = {} as Record<ChannelId, Float64Array | null>;
  const index = {} as Record<ChannelId, EnergyIndex>;
  for (const c of CHANNEL_IDS) {
    raw[c] = [];
    level[c] = null;
    const x = stems[CHANNEL_STEMS[c][0]!];
    if (!x || x.length === 0) continue;
    const e = new EnergyIndex(x, stemRate);
    // janela centrada de 48 ms: maior que o ciclo do grave, então o volume não treme com a onda
    const rel = new Float64Array(n);
    for (let i = 0; i < n; i++) rel[i] = e.rms(i / fps - 0.024, i / fps + 0.024) / ref;
    if (percentileOf(rel, 0.97) < STEM_SILENT_REL) continue;
    index[c] = e;
    level[c] = rel;
    raw[c] = ready[c] ?? detectOnsets(x, stemRate, c, e);
  }
  const own = dropLeaks(raw);

  const beats = {} as Record<ChannelId, Beat[]>;
  const intensity = {} as Record<ChannelId, Float64Array>;
  const onset = {} as Record<ChannelId, Float64Array>;
  const active = {} as Record<ChannelId, Uint8Array>;
  for (const c of CHANNEL_IDS) {
    const inten = new Float64Array(n);
    const on = new Float64Array(n);
    const act = new Uint8Array(n);
    intensity[c] = inten;
    onset[c] = on;
    active[c] = act;
    beats[c] = [];
    const rel = level[c];
    if (!rel || own[c].length === 0) continue;

    const e = index[c];
    const scale = Math.max(STEM_MIN_REL[c], percentileOf(rel, 0.97));
    // nota enterrada na mixagem naquele trecho não é evento audível
    const heard = own[c].filter((o) => {
      const mix = full.rms(o.t - 1, o.t + 1);
      return e.rms(o.t - 1, o.t + 1) > mix * BURIED_REL && o.level > ref * STEM_SILENT_REL;
    });
    beats[c] = heard.map((o) => ({ t: Math.round(o.t * 1e4) / 1e4, strength: o.strength }));

    let prev = 0;
    for (let i = 0; i < n; i++) {
      // curva suave (^0.8): notas médias continuam visíveis sem achatar os acentos
      const v = Math.pow(Math.min(1, rel[i]! / scale), 0.8);
      prev = Math.max(v, prev * 0.8);
      inten[i] = prev;
    }
    for (const b of beats[c]) {
      const i = Math.min(n - 1, Math.round(b.t * fps));
      on[i] = Math.max(on[i]!, b.strength);
    }
    const sounding = (t: number): boolean => (rel[Math.min(n - 1, Math.round(t * fps))] ?? 0) > scale * SOUNDING_REL;
    for (const [a, b] of phrasesOf(beats[c], sounding, base.duration)) {
      const end = Math.min(n - 1, Math.round(b * fps));
      for (let i = Math.round(a * fps); i <= end; i++) act[i] = 1;
    }
  }

  const frames: Frame[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = base.frames[i]!;
    const inf = {} as Record<ChannelId, number>;
    const onf = {} as Record<ChannelId, number>;
    const act = {} as Record<ChannelId, boolean>;
    for (const c of CHANNEL_IDS) {
      inf[c] = round3(intensity[c][i]!);
      onf[c] = round3(onset[c][i]!);
      act[c] = active[c][i] === 1;
    }
    frames[i] = { energy: b.energy, centroid: b.centroid, intensity: inf, onset: onf, active: act };
  }

  const tempo = estimateTempo(beats, base.duration);
  return {
    fps,
    duration: base.duration,
    frames,
    sections: detectSections(frames, base.duration, fps, beats),
    beats,
    tempo,
  };
}
