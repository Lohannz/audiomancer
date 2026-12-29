import {
  BEAT,
  MOVESET,
  MOVE_LIGHT_ALT,
  MOVE_LEAD,
  MOVE_WEIGHT,
  PLAYER_ABOVE_PX,
  PLAYER_BELOW_PX,
  type EnemyMove,
  type MoveRule,
  type PhraseStep,
} from './movesetConfig';
import type { ChannelId } from './types';

/**
 * A IA de escolha dos inimigos: pura e determinística (sem RNG, sem DOM).
 *
 * 1) A frase rítmica da classe (config) define o golpe PADRÃO daquela batida.
 * 2) As regras (config) olham a situação (distância, altura do jogador, se o
 *    inimigo está no chão/ar) e podem substituir o golpe padrão se tiverem
 *    score maior.
 *
 * O ritmo (batida do canal) continua decidindo QUANDO o golpe sai; aqui a IA
 * decide O QUÊ. Toda a regra é tabela em `movesetConfig.ts` — mexa lá.
 */
export interface BrainView {
  cls: ChannelId;
  /** Centro do inimigo. */
  ex: number;
  ey: number;
  /** Centro do jogador. */
  px: number;
  py: number;
  grounded: boolean;
  flying: boolean;
  /** Número do próximo ataque (1-based) — define a posição na frase. */
  seq: number;
  playerAir: boolean;
  /** Último golpe que o inimigo executou (para regras do tipo "não repetir"). */
  lastMove: EnemyMove | null;
}

export interface BrainChoice {
  /** Golpe escolhido — ou 'rest' (respiro da frase: consome a batida sem atacar). */
  move: PhraseStep;
  /** De onde veio: 'frase' ou o label da regra. */
  why: string;
  /** Posição dentro da frase (0-based). */
  slot: number;
  phraseLen: number;
}

function ruleMatches(rule: MoveRule, view: BrainView, slot: number, dist: number, playerAbove: boolean, playerBelow: boolean): boolean {
  if (rule.slots && rule.slots.length > 0 && !rule.slots.includes(slot)) return false;
  if (rule.grounded !== undefined && rule.grounded !== view.grounded) return false;
  if (rule.flying !== undefined && rule.flying !== view.flying) return false;
  if (rule.playerAbove !== undefined && rule.playerAbove !== playerAbove) return false;
  if (rule.playerBelow !== undefined && rule.playerBelow !== playerBelow) return false;
  if (rule.playerAir !== undefined && rule.playerAir !== view.playerAir) return false;
  if (rule.minDist !== undefined && dist < rule.minDist) return false;
  if (rule.maxDist !== undefined && dist > rule.maxDist) return false;
  if (rule.lastMoveNot && view.lastMove && rule.lastMoveNot.includes(view.lastMove)) return false;
  return true;
}

/** Decide o golpe do próximo ataque desta classe para a situação atual. */
export function chooseMoveAI(view: BrainView): BrainChoice {
  const cfg = MOVESET[view.cls];
  const phrase = (view.flying ? cfg.phrases?.flying : cfg.phrases?.grounded) ?? cfg.phrase ?? [];
  const phraseLen = phrase.length;
  const slot = phraseLen > 0 ? (((view.seq - 1) % phraseLen) + phraseLen) % phraseLen : 0;
  const defaultMove: PhraseStep = phrase[slot] ?? cfg.rules[0]?.move ?? 'hop';

  // Respiro da frase é sagrado: nenhuma regra ataca por cima dele (é a pausa que dá o "canto")
  if (defaultMove === 'rest') return { move: 'rest', why: 'frase', slot, phraseLen };

  const dx = view.px - view.ex;
  const dy = view.py - view.ey;
  const dist = Math.hypot(dx, dy);
  const playerAbove = dy <= -PLAYER_ABOVE_PX;
  const playerBelow = dy >= PLAYER_BELOW_PX;

  let bestMove = defaultMove;
  let bestWhy = 'frase';
  let bestScore = 1; // a frase padrão vale 1
  for (const rule of cfg.rules) {
    if (!ruleMatches(rule, view, slot, dist, playerAbove, playerBelow)) continue;
    if (rule.score > bestScore) {
      bestScore = rule.score;
      bestMove = rule.move;
      bestWhy = rule.label ?? 'regra';
    }
  }
  return { move: bestMove, why: bestWhy, slot, phraseLen };
}

// ---------------------------------------------------------------------------
// Leitura da batida (força do onset, batida rápida) — usada na hora de agendar
// ---------------------------------------------------------------------------

/** Batida candidata vista pela IA. */
export interface BeatView {
  /** Segundos até esta batida. */
  in: number;
  /** Força do onset (0..1) — vem da análise da música. */
  strength: number;
  /** Intervalo (s) até a próxima batida (Infinity se não houver por perto). */
  gap: number;
  /** Número de ordem da batida neste inimigo (1 = próxima). */
  ordinal: number;
}

/** O que a timeline entrega em `rhythm.upcoming`: tempo e força de cada batida. */
export interface UpcomingBeatView {
  in: number;
  strength: number;
}

function beatView(upcoming: readonly UpcomingBeatView[], i: number, beatSeq: number): BeatView {
  const u = upcoming[i]!;
  const next = upcoming[i + 1];
  return { in: u.in, strength: u.strength, gap: next ? next.in - u.in : Infinity, ordinal: beatSeq + i + 1 };
}

/** Todas as batidas à frente vistas pela IA (testes e depuração; o jogo lê uma por vez). */
export function beatViews(upcoming: readonly UpcomingBeatView[], beatSeq: number): BeatView[] {
  return upcoming.map((_, i) => beatView(upcoming, i, beatSeq));
}

/** A batida comporta este golpe? (leve: sempre; médio: não-rápida; pesado: forte e não-rápida) */
export function beatFits(move: EnemyMove, beat: BeatView): boolean {
  const weight = MOVE_WEIGHT[move];
  if (weight <= 1) return true;
  if (beat.gap < BEAT.fastGap) return false;
  if (weight >= 3 && beat.strength < BEAT.strongMin) return false;
  return true;
}

export interface ScheduledMove {
  move: EnemyMove;
  /** Observação para o debug (ex.: 'sem batida forte à vista', 'batida rápida → slash'). */
  note: string;
  /** Segundos até a batida escolhida (vira o tempo do telegrafo). */
  in: number;
}

/**
 * Escolhe a BATIDA que vai receber o golpe `desired` e adapta o golpe se preciso:
 *  - leve: primeira batida que dá tempo do telegrafo;
 *  - médio/pesado em batida rápida: vira a alternativa leve (MOVE_LIGHT_ALT);
 *  - pesado: prefere uma batida forte; se houver uma forte chegando em até
 *    `waitStrong`, espera (retorna null); se não houver, sai na fraca mesmo.
 * Retorna null quando ainda não é hora de começar o telegrafo (espera a batida).
 */
export function pickBeatForMove(
  upcoming: readonly UpcomingBeatView[],
  beatSeq: number,
  desired: EnemyMove,
): ScheduledMove | null {
  const lead = MOVE_LEAD[desired];
  const lo = lead - 1e-6;
  const hi = lead + BEAT.leadSlack;
  const weight = MOVE_WEIGHT[desired];

  let first: BeatView | null = null;
  let firstStrong: BeatView | null = null;
  let strongSoon = false;
  for (let i = 0; i < upcoming.length; i++) {
    if (upcoming[i]!.in < lo) continue;
    const bv = beatView(upcoming, i, beatSeq);
    if (bv.in <= hi) {
      if (!first) first = bv;
      if (beatFits(desired, bv)) {
        firstStrong = bv;
        break;
      }
      continue;
    }
    // fora da janela de agendamento: para quem é leve/médio, acabou; para pesado,
    // ainda vale saber se uma batida forte está chegando dentro de waitStrong
    if (weight < 3 || bv.in > lead + BEAT.waitStrong) break;
    if (beatFits(desired, bv)) {
      strongSoon = true;
      break;
    }
  }
  if (!first) return null;

  if (weight >= 3) {
    if (firstStrong) return { move: desired, note: '', in: firstStrong.in };
    if (strongSoon) return null; // espera a batida forte entrar na janela
    // não há batida forte à vista: sai na primeira batida mesmo fraca (mas nunca em batida rápida)
    if (first.gap < BEAT.fastGap) {
      const alt = MOVE_LIGHT_ALT[desired] ?? desired;
      return { move: alt, note: `batida rápida → ${alt}`, in: first.in };
    }
    return { move: desired, note: 'sem batida forte à vista', in: first.in };
  }

  // leve/médio: usa a primeira batida que comporta; se nenhuma comporta, rebaixa na primeira
  if (firstStrong) return { move: desired, note: '', in: firstStrong.in };
  if (MOVE_LIGHT_ALT[desired]) {
    const alt = MOVE_LIGHT_ALT[desired]!;
    return { move: alt, note: `batida rápida → ${alt}`, in: first.in };
  }
  return { move: desired, note: '', in: first.in };
}
