import { DEMUCS_STEM_KEYS, type DemucsStemKey, type DemucsStems } from './demucsTypes';

/**
 * Diagnóstico da saída do separador (Demucs). A GPU pode devolver lixo sem dar
 * erro (NaN, zeros, duração errada); só esses defeitos duros invalidam o
 * resultado. Resíduo, pico e clipping são métricas de qualidade: ficam em
 * `warnings` e no log, mas não descartam uma separação que ainda dá para jogar.
 */

export interface StemHealth {
  /** A saída tem defeito duro (NaN, mudo, buraco, duração errada)? */
  ok: boolean;
  /** Motivo do defeito duro, em português, ou null. */
  reason: string | null;
  /** Avisos de qualidade (resíduo, saturação); não invalidam a saída. */
  warnings: string[];
  /** Energia do que falta quando se somam os stems, relativa à música (dB; menor é melhor). */
  residualDb: number;
  /** Maior amplitude entre todos os stems. */
  peak: number;
  /** Fração de amostras presas em ±1 ou acima. */
  clipped: number;
}

export const STEM_LIMITS = {
  /** Um stem isolado pode passar de 1, mas não muito acima do pico da música. */
  peakRatio: 4,
  clipped: 0.01,
  /**
   * Medido com o modelo: música real soma de volta a -25 dB e timbre sintético
   * difícil a -5 dB. Ruído ou stems de outra música ficam em 0 dB ou acima.
   */
  residualDb: -2,
};

/** Trecho (amostras, ~1 s) usado para achar buracos: um segmento que a GPU devolveu zerado. */
const HOLE = 44100;

/** O bloco tem só números finitos? Olha todas as amostras: um NaN contamina o que vier depois. */
export function allFinite(x: Float32Array): boolean {
  let acc = 0;
  for (let i = 0; i < x.length; i++) acc += x[i]! * 0; // NaN e ±Inf viram NaN e nunca mais saem
  return acc === 0;
}

/** Compara os stems com a música (mono, mesma taxa). `keys` permite conferir só os que existem. */
export function checkStems(
  mix: Float32Array,
  stems: Partial<DemucsStems>,
  keys: readonly DemucsStemKey[] = DEMUCS_STEM_KEYS,
): StemHealth {
  const health: StemHealth = { ok: false, reason: null, warnings: [], residualDb: 0, peak: 0, clipped: 0 };
  const list: Float32Array[] = [];
  for (const k of keys) {
    const s = stems[k];
    if (!s || s.length === 0) return { ...health, reason: `faltou o stem ${k}` };
    if (Math.abs(s.length - mix.length) > 64) return { ...health, reason: `o stem ${k} veio com duração errada` };
    if (!allFinite(s)) return { ...health, reason: `o stem ${k} veio com valores inválidos` };
    list.push(s);
  }
  let mixPeak = 0;
  let mixE = 0;
  let errE = 0;
  let sumE = 0;
  let clipped = 0;
  let holeMix = 0;
  let holeSum = 0;
  let holes = 0;
  for (let i = 0; i < mix.length; i++) {
    if (i % HOLE === 0) {
      if (holeMix > HOLE * 1e-4 && holeSum < holeMix * 1e-4) holes++;
      holeMix = 0;
      holeSum = 0;
    }
    const m = mix[i]!;
    let sum = 0;
    for (const s of list) {
      const v = s[i] ?? 0;
      const a = v < 0 ? -v : v;
      if (a > health.peak) health.peak = a;
      if (a >= 0.9999) clipped++;
      sum += v;
    }
    const am = m < 0 ? -m : m;
    if (am > mixPeak) mixPeak = am;
    mixE += m * m;
    sumE += sum * sum;
    holeMix += m * m;
    holeSum += sum * sum;
    errE += (m - sum) * (m - sum);
  }
  health.clipped = clipped / Math.max(1, mix.length * list.length);
  if (mixE / Math.max(1, mix.length) < 1e-9) {
    // música muda: não há o que separar (e tudo zero é a resposta certa)
    return { ...health, ok: true, residualDb: -Infinity };
  }
  health.residualDb = 10 * Math.log10(Math.max(1e-12, errE / mixE));
  if (sumE < mixE * 1e-4) return { ...health, reason: 'todos os stems vieram mudos' };
  if (holes > 0) return { ...health, reason: `${holes} s de música voltaram mudos` };

  // Daqui para baixo são avisos de qualidade, não portão: a música ainda toca.
  if (health.peak > Math.max(1, mixPeak) * STEM_LIMITS.peakRatio) {
    health.warnings.push('a saída veio saturada');
  }
  if (health.residualDb > STEM_LIMITS.residualDb) {
    if (health.clipped > STEM_LIMITS.clipped) health.warnings.push(`a saída veio saturada (${(health.clipped * 100).toFixed(1)}% em ±1)`);
    health.warnings.push(`a soma dos stems não bate com a música (${health.residualDb.toFixed(1)} dB)`);
  } else if (health.clipped > STEM_LIMITS.clipped) {
    health.warnings.push(`a saída encostou em ±1 em ${(health.clipped * 100).toFixed(1)}% das amostras`);
  }
  return { ...health, ok: true };
}
