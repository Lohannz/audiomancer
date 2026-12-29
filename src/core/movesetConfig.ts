import type { ChannelId } from './types';

/**
 * ============================================================================
 *  MOVESETS & IA DOS INIMIGOS — ARQUIVO DE AJUSTE RÁPIDO
 * ============================================================================
 * Tudo o que define "como cada classe se comporta" está aqui, em português:
 *
 *  - phrase / phrases : a FRASE RÍTMICA — um golpe (ou 'rest' = respiro) por
 *                       batida do canal do instrumento (o ciclo reinicia ao
 *                       acabar). 'rest' consome uma batida SEM atacar: é o
 *                       "suspiro" entre frases que dá a sensação de canto/música.
 *                       Trocar a ordem ou os nomes aqui muda o ritmo dos ataques.
 *  - rules            : as ESCOLHAS da IA — regras situacionais que substituem o
 *                       golpe da frase quando as condições batem. `score` maior
 *                       vence (a frase padrão vale 1). A primeira regra vence no
 *                       empate. `label` é o texto que aparece no debug do modo teste.
 *  - path             : o CAMINHO — velocidade e onde a classe quer ficar
 *                       (perseguir, manter distância, orbitar, altitude, recuar).
 *  - identity/pathLabel: textos descritivos (aparecem no debug).
 *
 * Depois de editar, rode `npm test` (há testes para as regras principais) ou
 * teste no Modo teste (o debug mostra a intenção atual de cada inimigo).
 * Os NÚMEROS DE CADA GOLPE (dano, velocidade dos projéteis, recuperação e
 * quantidades) ficam em `platformSim.ts` (função `fireMove`) e no MOVE_LEAD
 * abaixo (telegrafo em segundos antes da batida).
 * Em desenvolvimento, `window.__audiomancer.moveset` expõe este objeto (mutável)
 * para brincar pelo console sem rebuildar.
 */

export type EnemyMove =
  // Drummer (chão): pulinho, rolagem rasteira, salto com impacto
  | 'hop'
  | 'roll'
  | 'slamJump'
  // Basser (híbrido chão/voo): orbe, onda rasteira, decolagem, rajada aérea, slam aéreo
  | 'bassShot'
  | 'wave'
  | 'takeoff'
  | 'airVolley'
  | 'bassSlam'
  // Guiter (chão): corte, corte ascendente, salto-corte, finisher
  | 'slash'
  | 'risingSlash'
  | 'leapSlash'
  | 'finisher'
  // Synth (voo): nota mirada, leque de acorde, rasante (fuga)
  | 'note'
  | 'chordFan'
  | 'flyBy'
  // Vocal (voo): bote, rajada de vibrato, rasante em curva
  | 'dive'
  | 'vibrato'
  | 'swoop'
  // Piano (chão): nota curta, glissando rasteiro, arpejo em escada
  | 'staccato'
  | 'glissando'
  | 'arpeggio';

/** Passo da frase rítmica: um golpe ou 'rest' (respiro: consome a batida sem atacar). */
export type PhraseStep = EnemyMove | 'rest';

/** Regra de escolha da IA: se TODAS as condições baterem, o golpe pode ser escolhido. */
export interface MoveRule {
  move: EnemyMove;
  /** Prioridade (a frase padrão vale 1; empate fica com a frase/primeira regra). */
  score: number;
  /** Rótulo curto do "porquê" (debug do modo teste). */
  label?: string;
  // ---- condições (todas as preenchidas precisam bater) ----
  /** Distância (px, centro a centro) mínima para a regra valer. */
  minDist?: number;
  /** Distância (px, centro a centro) máxima para a regra valer. */
  maxDist?: number;
  /** Jogador acima do inimigo? (≥ PLAYER_ABOVE_PX) */
  playerAbove?: boolean;
  /** Jogador abaixo do inimigo? (≥ PLAYER_BELOW_PX) */
  playerBelow?: boolean;
  /** Jogador está no ar? */
  playerAir?: boolean;
  /** Exige o inimigo no chão. */
  grounded?: boolean;
  /** Exige o inimigo em voo. */
  flying?: boolean;
  /** Posições da frase (0-based) em que a regra pode entrar; vazio = qualquer uma. */
  slots?: number[];
  /** Não vale se o ÚLTIMO golpe executado foi um destes (evita repetir à toa). */
  lastMoveNot?: EnemyMove[];
}

/** Como a classe se locomove (o "caminho"). */
export interface PathTuning {
  /** Velocidade base de locomoção (px/s); escala com a intensidade do canal. */
  speed: number;
  // --- voadores ---
  /** Raio horizontal da órbita em volta do jogador. */
  orbit?: number;
  /** Velocidade angular da órbita (rad/s). */
  orbitRate?: number;
  /** Altura alvo do centro acima do centro do jogador (px; negativo = abaixo). */
  hoverAbove?: number;
  /** Amplitude do sobe-e-desce vertical da órbita (px). */
  wobble?: number;
  /** Se o jogador chegar mais perto que isso, o voador foge na direção oposta. */
  retreat?: number;
  // --- chão ---
  /** Distância horizontal mínima que tenta manter (recua se o jogador colar). */
  keepMin?: number;
  /** Distância horizontal máxima que tenta manter (avança se o jogador se afastar). */
  keepMax?: number;
  /**
   * "Groove" 0..1: fração de cada ciclo de batida em que o inimigo SE MOVE.
   * Ex.: 0.5 = anda na primeira metade do tempo entre batidas e PARA na segunda
   * (andando, parando, andando… no ritmo, como quem canta). 1/ausente = anda sempre.
   */
  groove?: number;
}

export interface ClassMoveset {
  /** Papel da classe em uma frase. */
  identity: string;
  /** Nome do comportamento de locomoção (aparece no debug do modo teste). */
  pathLabel: string;
  /** Frase rítmica: um golpe (ou 'rest') por batida do canal; ciclo. */
  phrase?: PhraseStep[];
  /** Basser alterna chão ↔ voo: frase própria em cada modo (reinicia ao trocar). */
  phrases?: { grounded: PhraseStep[]; flying: PhraseStep[] };
  /** Escolhas situacionais (maior score vence). */
  rules: MoveRule[];
  path: PathTuning;
}

/** Limiares de "jogador acima/abaixo" (px) usados nas regras. */
export const PLAYER_ABOVE_PX = 60;
export const PLAYER_BELOW_PX = 60;

/**
 * ============================================================================
 *  PESO DOS GOLPES E LEITURA DA BATIDA (força do onset / batida rápida)
 * ============================================================================
 * O ritmo decide QUANDO; estas tabelas deixam a IA ler COMO é a batida:
 *  - peso 1 (leve): sai em qualquer batida.
 *  - peso 2 (médio): não sai em "batida rápida" (próxima batida muito perto).
 *  - peso 3 (pesado): só em batida FORTE (onset >= strongMin) e não-rápida;
 *    se a batida agendável for fraca, espera até `waitStrong` s por uma forte;
 *    se não houver forte à vista, sai na fraca mesmo (para o moveset nunca sumir).
 *  - batida rápida (intervalo até a próxima < fastGap): médio/pesado viram a
 *    alternativa leve de MOVE_LIGHT_ALT (ex.: finisher → slash).
 */
export type MoveWeight = 1 | 2 | 3;

export const MOVE_WEIGHT: Record<EnemyMove, MoveWeight> = {
  // Drummer
  hop: 1,
  roll: 2,
  slamJump: 3,
  // Basser
  bassShot: 1,
  wave: 2,
  takeoff: 2,
  airVolley: 1,
  bassSlam: 3,
  // Guiter
  slash: 1,
  risingSlash: 2,
  leapSlash: 2,
  finisher: 3,
  // Synth
  note: 1,
  chordFan: 3,
  flyBy: 2,
  // Vocal
  dive: 1,
  vibrato: 2,
  swoop: 2,
  // Piano
  staccato: 1,
  glissando: 2,
  arpeggio: 3,
};

/** O que o golpe vira quando a batida é rápida demais para ele (sempre mais leve). */
export const MOVE_LIGHT_ALT: Partial<Record<EnemyMove, EnemyMove>> = {
  slamJump: 'hop',
  roll: 'hop',
  wave: 'bassShot',
  takeoff: 'bassShot',
  bassSlam: 'airVolley',
  finisher: 'slash',
  risingSlash: 'slash',
  leapSlash: 'slash',
  chordFan: 'note',
  flyBy: 'note',
  vibrato: 'dive',
  swoop: 'dive',
  glissando: 'staccato',
  arpeggio: 'staccato',
};

/** Projéteis que cada golpe solta (o maior caso, na classe assinatura); ausente = nenhum. */
export const MOVE_SHOTS: Partial<Record<EnemyMove, number>> = {
  bassShot: 1,
  airVolley: 3,
  finisher: 1,
  note: 1,
  chordFan: 7,
  vibrato: 5,
  staccato: 2,
  arpeggio: 7,
};

/**
 * Teto de projéteis inimigos na sala, contando os já prometidos por um aviso. Com o ar cheio o
 * inimigo respira nessa batida: música densa continua no ritmo sem virar uma parede.
 */
export const AIR_BUDGET = 18;

/** Ajustes de leitura da batida. */
export const BEAT = {
  /** Força mínima do onset (0..1) para uma batida contar como FORTE (golpe pesado). */
  strongMin: 0.5,
  /** Intervalo (s) até a próxima batida abaixo disso = batida rápida (só leve). */
  fastGap: 0.28,
  /** Quanto tempo (s) um golpe pesado espera por uma batida forte antes de sair na fraca. */
  waitStrong: 1.2,
  /**
   * Folga (s) além do telegrafo: o inimigo só começa o windup quando a batida
   * chega a `lead + leadSlack`. Pequena de propósito: o telegrafo ocupa só o
   * necessário e sobra TEMPO entre as ações para o inimigo andar/parar no groove.
   */
  leadSlack: 0.08,
};

/** Telegrafo de cada golpe (segundos de antecedência até a batida em que dispara). */
export const MOVE_LEAD: Record<EnemyMove, number> = {
  hop: 0.16,
  roll: 0.34,
  slamJump: 0.5,
  bassShot: 0.26,
  wave: 0.38,
  takeoff: 0.4,
  airVolley: 0.34,
  bassSlam: 0.46,
  slash: 0.28,
  risingSlash: 0.32,
  leapSlash: 0.34,
  finisher: 0.55,
  note: 0.24,
  chordFan: 0.5,
  flyBy: 0.42,
  dive: 0.36,
  vibrato: 0.32,
  swoop: 0.44,
  staccato: 0.22,
  glissando: 0.36,
  arpeggio: 0.5,
};

/**
 * ============================================================================
 *  AS SEIS CLASSES
 * ============================================================================
 */
export const MOVESET: Record<ChannelId, ClassMoveset> = {
  // ------------------------------------------------------------------ DRUMMER
  drummer: {
    identity: 'Brigão de chão: sem projétil, tudo no corpo e no impacto',
    pathLabel: 'CAÇA',
    // groove de bateria: passo, passo, prato (slam), virada (roll) e UM TEMPO DE RESPIRO
    phrase: ['hop', 'hop', 'slamJump', 'roll', 'rest'],
    rules: [
      { move: 'roll', score: 6, minDist: 300, grounded: true, label: 'longe → roll para fechar' },
      { move: 'slamJump', score: 6, playerAbove: true, grounded: true, label: 'acima → salto-slam' },
    ],
    path: { speed: 84, groove: 0.55 },
  },

  // ------------------------------------------------------------------- BASSER
  basser: {
    identity: 'Tanque híbrido: avança no chão, decola, bombardeia de cima e desce com slam',
    pathLabel: 'HÍBRIDO',
    // chão: orbe → onda → decola → respiro | voo: rajada aérea → slam → respiro
    // (o ciclo reinicia ao pousar/decolar)
    phrases: {
      grounded: ['bassShot', 'wave', 'takeoff', 'rest'],
      flying: ['airVolley', 'bassSlam', 'rest'],
    },
    rules: [
      { move: 'takeoff', score: 8, grounded: true, playerAbove: true, label: 'acima → decola' },
    ],
    path: { speed: 72, orbit: 170, orbitRate: 0.95, hoverAbove: 85, wobble: 70, groove: 0.6 },
  },

  // ------------------------------------------------------------------ GUITER
  guiter: {
    identity: 'Duelista de chão: mantém distância de espada, sobe com rising e fecha com leap + finisher',
    pathLabel: 'RIFF',
    // riff de 3 acordes + respiro, depois um salto-corte + respiro (não é metralhadora)
    phrase: ['slash', 'slash', 'finisher', 'rest', 'leapSlash', 'rest'],
    rules: [
      { move: 'risingSlash', score: 8, playerAbove: true, maxDist: 260, grounded: true, label: 'acima → corte ascendente' },
      { move: 'leapSlash', score: 6, minDist: 320, grounded: true, label: 'longe → salto-corte' },
    ],
    path: { speed: 108, keepMin: 140, keepMax: 250, groove: 0.5 },
  },

  // ------------------------------------------------------------------- SYNTH
  synth: {
    identity: 'Artilheiro voador: mantém distância, atira notas e foge com fly-by',
    pathLabel: 'KITE',
    // arpejo de notas, acorde e rasante — e um respiro para reposicionar
    phrase: ['note', 'note', 'note', 'chordFan', 'flyBy', 'rest'],
    rules: [
      {
        move: 'flyBy',
        score: 7,
        maxDist: 120,
        flying: true,
        slots: [0, 1, 2],
        lastMoveNot: ['flyBy'],
        label: 'colou → fly-by para escapar',
      },
    ],
    path: { speed: 105, orbit: 205, orbitRate: 0.85, hoverAbove: 10, wobble: 55, retreat: 140, groove: 0.6 },
  },

  // ------------------------------------------------------------------- VOCAL (vox)
  vox: {
    identity: 'Predadora aérea: circula acima, bota com mira antecipada e curva no swoop',
    pathLabel: 'PREDADOR',
    // melisma: bote, bote, vibrato, curva e um SUSPIRO (respiro) antes de repetir
    phrase: ['dive', 'dive', 'vibrato', 'swoop', 'rest'],
    rules: [
      { move: 'vibrato', score: 5, maxDist: 70, flying: true, slots: [0, 1], label: 'colado → vibrato' },
    ],
    path: { speed: 115, orbit: 85, orbitRate: 1.6, hoverAbove: 120, wobble: 26, retreat: 60, groove: 0.7 },
  },

  // ------------------------------------------------------------------- PIANO
  piano: {
    identity: 'Esgrimista de teclas: troca de lado com glissando e solta arpejo em escada',
    pathLabel: 'TROCA DE LADO',
    // staccato → glissando (atravessa) → staccato do outro lado → arpejo em escada → respiro
    phrase: ['staccato', 'glissando', 'staccato', 'arpeggio', 'rest'],
    rules: [
      {
        move: 'glissando',
        score: 8,
        maxDist: 110,
        grounded: true,
        slots: [0, 2],
        lastMoveNot: ['glissando'],
        label: 'colou → glissando para o outro lado',
      },
      { move: 'arpeggio', score: 6, playerAbove: true, grounded: true, label: 'acima → arpejo' },
    ],
    path: { speed: 80, keepMin: 165, keepMax: 260, groove: 0.5 },
  },
};
