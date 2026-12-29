import { DEMUCS_STEM_KEYS, type DemucsStemKey, type DemucsStems } from './demucsTypes';

/**
 * Confere se o que saiu do separador é música de verdade antes de jogar com isso ou salvar.
 * GPUs com driver ruim devolvem NaN, zeros ou ruído saturado sem dar erro nenhum; sem esta
 * checagem o lixo ia para a biblioteca e a música ficava quebrada para sempre.
 */

export interface StemHealth {
  ok: boolean;
  /** Motivo da recusa em português, para mostrar ao jogador e registrar no console. */
  reason: string | null;
  /** Algo estranho que não justifica jogar o resultado fora. */
  warning: string | null;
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
   * Medido com o modelo: música real soma de volta a -25 dB e timbre sintético difícil a -5 dB.
   * Acima de `suspectDb` só avisa. Recusar custa caro (o jogador perde os instrumentos), então
   * isso só acontece acima de `garbageDb`: erro com o dobro da energia da música não é separação.
   */
  suspectDb: -2,
  garbageDb: 3,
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
  const health: StemHealth = { ok: false, reason: null, warning: null, residualDb: 0, peak: 0, clipped: 0 };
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
  if (mixE / Math.max(1, mix.length) < 1e-9) return { ...health, ok: true, residualDb: -Infinity }; // música muda
  health.residualDb = 10 * Math.log10(Math.max(1e-12, errE / mixE));
  if (sumE < mixE * 1e-4) return { ...health, reason: 'todos os stems vieram mudos' };
  if (health.residualDb > STEM_LIMITS.garbageDb) {
    return { ...health, reason: `a soma dos stems não bate com a música (${health.residualDb.toFixed(1)} dB)` };
  }
  const saturated =
    health.peak > Math.max(1, mixPeak) * STEM_LIMITS.peakRatio ||
    (health.clipped > STEM_LIMITS.clipped && health.residualDb > STEM_LIMITS.suspectDb);
  if (holes > 0) health.warning = `${holes} s de música voltaram mudos`;
  else if (saturated) health.warning = 'picos altos demais';
  else if (health.residualDb > STEM_LIMITS.suspectDb) {
    health.warning = `a soma dos stems se afasta da música (${health.residualDb.toFixed(1)} dB)`;
  }
  return { ...health, ok: true };
}
