import { frameAt, sectionAt, signatureOf } from './analysis';
import { ENEMIES, ENEMY_ORDER } from './enemies';
import {
  ABILITIES,
  GROUND_Y,
  ROOM_H,
  SHRINE_Y,
  generateWorld,
  type AbilityId,
  type Rect,
  type RoomDef,
  type WorldDef,
} from './platformWorld';
import { chooseMoveAI, pickBeatForMove, type BrainView } from './enemyBrains';
import { AIR_BUDGET, MOVE_SHOTS, MOVESET, MOVE_LEAD, type EnemyMove, type PathTuning } from './movesetConfig';
import { createBossMotion, primeBossMotion, stepBossMotion, type BossMotion } from './bossMotion';
import type { Beat } from './onsets';
import { RhythmReader, beatPeriod, beatsOf, firstAfter, noteRun, subdivision, type RhythmStep } from './rhythm';
import { createRng, pickWeighted, randRange } from './rng';
import { CHANNEL_IDS, type ChannelId, type Frame, type InputState, type SectionLabel, type Timeline } from './types';

export type { EnemyMove } from './movesetConfig';
export type { Beat } from './onsets';
export { beatsOf, type UpcomingBeat } from './rhythm';

// ---------- físico do jogador ----------
export const P_GRAVITY = 2100;
export const P_JUMP_V = 720;
export const P_MOVE_SPEED = 300;
export const P_ACCEL_GROUND = 3600;
export const P_ACCEL_AIR = 2400;
export const P_MAX_FALL = 900;
export const P_COYOTE = 0.1;
export const P_JUMP_BUFFER = 0.12;

/**
 * Investida (dash): avanço rápido de DISTÂNCIA FIXA na direção das direcionais
 * (ou do facing). Não tem recarga por tempo: a carga volta sempre que o jogador
 * toca o chão (ou eventos que resetam, como quicar no chefe).
 */
export const P_DASH_DIST = 190;
export const P_DASH_TIME = 0.12;
export const P_DASH_SPEED = P_DASH_DIST / P_DASH_TIME;
export const P_DASH_INVULN = 0.24;

/** Quicar no chefe (caindo por cima do corpo): impulso do quique, e a investida e o salto duplo resetam. */
export const P_STOMP_V = 760;

/**
 * Explosão carregada (C): a barra enche com o tempo; cheia, C dispara um LEQUE de
 * projéteis na direção em que o jogador olha. Os projéteis atravessam a sala
 * ferindo inimigos/chefe e limpando projéteis/orbes pelo caminho, e só estouram
 * ao bater na lateral (parede, sólido ou limite da sala).
 */
export const P_CHARGE_TIME = 2.5;
/** Dano de CADA projétil da rajada (cada alvo é ferido uma vez por projétil). */
export const P_BLAST_DAMAGE = 24;
/** Quantidade de projéteis do leque. */
export const P_BLAST_COUNT = 9;
/** Velocidade dos projéteis (px/s). */
export const P_BLAST_SPEED = 1500;
/** Raio de colisão/visual de cada projétil (px). */
export const P_BLAST_RADIUS = 12;
/** Raio visual do estouro ao bater na lateral (px). */
export const P_BLAST_BURST_RADIUS = 58;
/** Faixa vertical da parede lateral coberta pelo leque (px no mundo). */
export const P_BLAST_FAN_TOP = 84;
export const P_BLAST_FAN_BOTTOM = GROUND_Y - 64;

export const P_GLIDE_FALL = 95;
export const P_GLIDE_ACCEL = 700;

export const P_PLAYER_W = 26;
export const P_PLAYER_H = 42;
export const P_PLAYER_HP = 100;
export const P_HIT_INVULN = 0.7;
export const P_PIT_DAMAGE = 18;

/** Espada do jogador: golpe em arco na direção da mira (livre, sem relação com o beat). */
export const P_SWORD_DAMAGE = 24;
export const P_SWORD_RANGE = 86;
/** Meia-abertura do arco do golpe (radianos, ~66°). */
export const P_SWORD_ARC = 1.15;
export const P_SWORD_CD = 0.3;
export const P_SWORD_ANIM = 0.16;

// Constantes do projétil do jogador (usadas pela arena; o plataforma usa a espada).
export const P_BULLET_SPEED = 780;
export const P_BULLET_RADIUS = 4;
export const P_BULLET_LIFE = 0.95;
export const P_BULLET_DAMAGE = 12;
export const P_FIRE_CD = 0.17;

/** Largura do portal (parede de energia) na saída direita. */
export const GATE_W = 26;

/** Caixa de colisão dos inimigos (x = centro, y = pés). */
export const ENEMY_BOX: Record<ChannelId, { w: number; h: number; fly: boolean }> = {
  basser: { w: 46, h: 42, fly: false },
  guiter: { w: 30, h: 34, fly: false },
  synth: { w: 32, h: 28, fly: true },
  vox: { w: 28, h: 26, fly: true },
  drummer: { w: 28, h: 30, fly: false },
  piano: { w: 30, h: 32, fly: false },
};

export interface PlatformInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;
  dashPressed: boolean;
  /** Ataque básico (X): golpe de espada na direção em que o jogador está olhando (facing). */
  attack: boolean;
  /** Explosão carregada (C): com a barra cheia, solta a explosão na direção em que olha. */
  blastPressed: boolean;
  /** Mouse: clique = golpe de espada mirado no cursor. */
  shoot: boolean;
  aimX: number;
  aimY: number;
}

export const EMPTY_PLATFORM_INPUT: PlatformInput = {
  left: false,
  right: false,
  up: false,
  down: false,
  jumpPressed: false,
  jumpHeld: false,
  dashPressed: false,
  attack: false,
  blastPressed: false,
  shoot: false,
  aimX: 0,
  aimY: 0,
};

export interface PPlayer {
  x: number;
  /** Pés (base da caixa). */
  y: number;
  vx: number;
  vy: number;
  onGround: boolean;
  coyote: number;
  jumpBuffer: number;
  airJumps: number;
  facing: number;
  aimX: number;
  aimY: number;
  shootAnim: number;
  hp: number;
  maxHp: number;
  invuln: number;
  hitFlash: number;
  fireCd: number;
  dashT: number;
  /** Investida disponível? Gasta ao usar; volta ao tocar o chão (ou quicar no chefe). */
  dashReady: boolean;
  /** Direção da investida (vetor unitário: 8 direções a partir das setas/direcionais). */
  dashDirX: number;
  dashDirY: number;
  /** Carga da explosão (0..1): enche com o tempo, C gasta quando está cheia. */
  charge: number;
  /** Ângulo do golpe de espada em andamento (para o render). */
  swingAng: number;
  gliding: boolean;
  /** Último ponto firme no chão (respawn ao cair em vão). */
  safeX: number;
  safeY: number;
}

// (Os golpes possíveis — EnemyMove — e o ajuste de cada classe ficam em movesetConfig.ts)

/** Fases do golpe: idle → windup (telegrafa antes da batida) → strike → recover. */
export type EnemyAct = 'idle' | 'windup' | 'strike' | 'recover';

export interface PEnemy {
  id: number;
  cls: ChannelId;
  x: number;
  /** Pés (base da caixa). */
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  /** Impulso horizontal com atrito (persiste mesmo se o canal calar). */
  ivx: number;
  /** Impulso vertical de voadores (Vox/Synth/Basser em voo). */
  ivy: number;
  /** Velocidade horizontal de salto (Drummer/Guiter) — some ao pousar. */
  airVx: number;
  hp: number;
  maxHp: number;
  active: boolean;
  intensity: number;
  age: number;
  grounded: boolean;
  /** Em voo livre agora (Synth/Vocal sempre; Basser alterna chão ↔ voo). */
  flying: boolean;
  contactCd: number;
  hitFlash: number;
  facing: number;
  phase: number;
  orbitDir: number;
  homeX: number;
  homeY: number;
  /** Classe assinatura da música (mais forte, aura própria). */
  elite: boolean;
  // --- moveset rítmico ---
  act: EnemyAct;
  move: EnemyMove | null;
  /** Tempo restante da fase atual (só corre enquanto o canal está ativo). */
  actT: number;
  actDur: number;
  /** Quantas batidas do canal já tocaram desde que nasceu. */
  beatSeq: number;
  /** Quantos golpes este inimigo já começou a preparar (define o combo do moveset). */
  moveSeq: number;
  /** Pulso visual 1→0 a cada batida do canal. */
  beatPulse: number;
  /** 0→1 durante o windup (carregamento do golpe). */
  charge: number;
  /** Drummer/Basser: o próximo pouso dispara a onda de choque. */
  slamPending: boolean;
  /** Vetor de investida/bote em andamento (roll, takeoff, dive, fly-by, swoop, slam). */
  rushVx: number;
  rushVy: number;
  /** Tempo restante da investida (independe da fase `act`; só corre com canal ativo). */
  rushT: number;
  /** Tempo restante de perseguição durante a investida (curva do swoop). */
  rushHome: number;
  /** Intenção atual da IA (para o debug do modo teste): comportamento ou golpe. */
  intent: string;
  /** Por que a IA escolheu esse golpe (label da regra ou 'frase'). */
  intentWhy: string;
  /** Último golpe executado (usado por regras do tipo "não repetir"). */
  lastMove: EnemyMove | null;
  /** Segundos desde a última batida do canal (para o "groove": andar em pulso com a batida). */
  beatAge: number;
}

/** Tiro agendado (arpejo em escada do Piano): entra na fila e vira bala depois de `delay`. */
export interface PPendingShot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  damage: number;
  cls: ChannelId;
  kind: BulletKind;
  delay: number;
}

export type BulletKind = 'shot' | 'note' | 'wave' | 'slash' | 'chord' | 'vibrato' | 'bass';

export interface PBullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  damage: number;
  friendly: boolean;
  cls: ChannelId | null;
  kind: BulletKind;
}

/** Projétil da explosão carregada (C): viaja em linha reta até estourar na lateral da sala. */
export interface PBlastShot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  /** Sentido horizontal do disparo: +1 direita, -1 esquerda. */
  dirX: number;
  /** X da parede lateral que ele vai atingir (0 ou room.width). */
  wallX: number;
  /** Inimigos já atingidos por este projétil (atravessa, mas fere cada um uma vez). */
  hitIds: number[];
  hitBoss: boolean;
  /** Atingiu algo no caminho? (destaca o estouro na lateral) */
  hitAny: boolean;
  age: number;
  /** Fase da animação (visual). */
  seed: number;
}

/** Onda de choque radial do Drummer (pouso do slam): fere quem está no chão. */
export interface PShock {
  x: number;
  y: number;
  r: number;
  maxR: number;
  speed: number;
  life: number;
  maxLife: number;
  damage: number;
  color: string;
  hit: boolean;
  cls: ChannelId;
}

/**
 * Golpes do chefe (modo boss). Cada instrumento tem UM golpe próprio e NENHUM deles
 * é rajada de projéteis: são áreas/faixas/teclas/orbes telegrafados no ritmo do canal.
 *   shock  (Drummer) — anel de choque rasteiro no chão (pule ou saia da área)
 *   column (Basser)  — coluna de grave no seu lugar (saia para o lado)
 *   lane   (Guiter)  — corte horizontal na sua altura (suba/desça da faixa)
 *   chord  (Synth)   — acorde de colunas em sequência (arpejo) em 7 faixas (vá para uma faixa segura)
 *   key    (Piano)   — teclas caindo em cascata (desvie pelos vãos)
 *   orb    (Vocal)   — orbes de vibrato que te perseguem (corte com a espada ou corra)
 */
export type BossHazardKind = 'shock' | 'column' | 'lane' | 'chord' | 'key' | 'orb';

export interface PBossHazard {
  kind: BossHazardKind;
  cls: ChannelId;
  x: number;
  y: number;
  /** Meia-largura (coluna/tecla/anel) ou meia-largura da faixa. */
  hw: number;
  /** Meia-altura da faixa (lane) ou meia-altura visual (tecla); raio (orb). */
  hh: number;
  vx: number;
  vy: number;
  /** Velocidade: anel de choque, queda da tecla ou perseguição do orbe. */
  speed: number;
  /** Tempo restante até o golpe disparar (aviso/telegrafo). */
  delay: number;
  delay0: number;
  /** Tempo de vida depois de disparado (visual/colisão contínua). */
  life: number;
  life0: number;
  damage: number;
  /** Força do golpe 0..1 (intensidade do canal + acento da batida). */
  power: number;
  hit: boolean;
  /** Já disparou (delay <= 0). */
  live: boolean;
  /** Tecla: já chegou ao chão (aí `life` conta o clarão do impacto). */
  done: boolean;
}

/** Golpe em andamento do chefe (um por vez): carrega até a batida do canal e depois recupera. */
export interface PBossAct {
  cls: ChannelId;
  kind: BossHazardKind;
  power: number;
  /** Segundos até a batida que dispara o golpe (aviso). */
  windup: number;
  windup0: number;
  /** Segundos restantes de ocupação (aviso + golpe + recuperação). */
  busy: number;
  /** A batida já tocou? */
  struck: boolean;
}

export type PlatformEvent =
  | { type: 'shoot'; x: number; y: number; angle: number }
  | { type: 'sword'; x: number; y: number; angle: number; hit: boolean }
  | { type: 'bossHit'; x: number; y: number; damage: number }
  | { type: 'bossDown'; x: number; y: number }
  | { type: 'bossStrike'; x: number; y: number; cls: ChannelId; kind: BossHazardKind }
  | { type: 'hit'; x: number; y: number; cls: ChannelId }
  | { type: 'kill'; x: number; y: number; cls: ChannelId; gain: number }
  | { type: 'spawn'; x: number; y: number; cls: ChannelId }
  | { type: 'enemyShoot'; x: number; y: number; cls: ChannelId }
  | { type: 'slam'; x: number; y: number; radius: number; cls: ChannelId }
  | { type: 'takeoff'; x: number; y: number; cls: ChannelId }
  | { type: 'rush'; x: number; y: number; cls: ChannelId }
  | { type: 'slash'; x: number; y: number; dir: number; finisher: boolean; cls: ChannelId }
  | { type: 'hurt'; x: number; y: number; amount: number }
  | { type: 'dash'; x: number; y: number; dx: number; dy: number }
  | { type: 'stomp'; x: number; y: number }
  | { type: 'blast'; x: number; y: number; angle: number; radius: number; hit: boolean }
  | { type: 'blastBurst'; x: number; y: number; angle: number; radius: number; hit: boolean }
  | { type: 'jump'; x: number; y: number; double?: boolean }
  | { type: 'land'; x: number; y: number; vy: number }
  | { type: 'relic'; x: number; y: number; ability: AbilityId }
  | { type: 'gate'; x: number; y: number; ability: AbilityId }
  | { type: 'room'; index: number; from: 'left' | 'right' }
  | { type: 'pit'; x: number; y: number }
  | { type: 'win' }
  | { type: 'lose' };

export type PlatformStatus = 'playing' | 'won' | 'dead';

export interface PlatformStats {
  score: number;
  kills: number;
  killsByClass: Record<ChannelId, number>;
  shotsFired: number;
  hits: number;
  damageTaken: number;
  roomsVisited: number;
  relics: number;
}

/** O CHEFE (modo boss): a própria música — um corpo central com os 6 instrumentos orbitando. */
export interface PBoss {
  /** Centro do corpo. */
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  radius: number;
  age: number;
  /** Flash de dano (s). */
  flash: number;
  /** Invulnerável na transição de fase (s). */
  invuln: number;
  /** Cooldown de tiro do corpo a corpo (s). */
  contactCd: number;
  /** Identificador da fase atual (= seção da música). */
  phaseKey: string;
  /** Índice da fase/seção atual. */
  phaseIndex: number;
  /** Instante (tempo da música, s) em que cada instrumento atacou pela última vez (-99 = nunca). */
  lastAttack: Record<ChannelId, number>;
  /** Próxima batida (tempo da música, s) em que cada instrumento pode voltar a atacar (pula 1–2 batidas próprias). */
  nextBeatAt: Record<ChannelId, number>;
  /** Quantos golpes cada instrumento já deu (alterna as variações das fases intensas). */
  moveCount: Record<ChannelId, number>;
  /** Golpes que faltam nesta frase; ao zerar, o chefe respira por alguns tempos. */
  phraseLeft: number;
  /** Respiro entre frases (s): janela limpa para o jogador atacar. */
  rest: number;
  /** Golpe atual (aviso até a batida + recuperação), ou null se o chefe está livre. */
  act: PBossAct | null;
  /** IA de movimento do corpo (analisa os envelopes do RMS: deriva, arcos, figura-8, investida, mergulho). */
  motion: BossMotion;
}

export interface PlatformState {
  world: WorldDef;
  timeline: Timeline;
  roomIndex: number;
  /** Presente só no modo boss: o chefe que é a música. */
  boss?: PBoss;
  /** Avisos e golpes vivos do chefe (só no modo boss). */
  bossHazards: PBossHazard[];
  /** Tempo de jogo (segundos reais desde o início da run). */
  time: number;
  status: PlatformStatus;
  player: PPlayer;
  abilities: Record<AbilityId, boolean>;
  enemies: PEnemy[];
  bullets: PBullet[];
  /** Tiros escalonados aguardando o atraso (arpejo do Piano). */
  pending: PPendingShot[];
  /** Projéteis vivos da explosão carregada (C). */
  blastShots: PBlastShot[];
  shocks: PShock[];
  events: PlatformEvent[];
  stats: PlatformStats;
  combo: number;
  comboTimer: number;
  classCounts: Record<ChannelId, number>;
  visited: boolean[];
  nextId: number;
  nextSpawnIn: number;
  gateHintCd: number;
  /** Posição da música no passo anterior (detecta batidas e a volta do loop). */
  prevMusicTime: number;
  /** Classe mais característica da música (mais forte e mais frequente). */
  signature: ChannelId;
  /** A assinatura é a voz sintetizada (canal Vocal)? */
  vocalSignature: boolean;
  /** Modo teste/laboratório: sem dano, sem portais, uma classe escolhida por vez. */
  sandbox: boolean;
  sandboxClass: ChannelId | null;
  /** Usa o metrônomo/força de canal no laboratório (análise por bandas). */
  sandboxMetronome: boolean;
  rng: () => number;
  seed: number;
}

export interface PlatformOptions {
  seed?: number;
  /** Modo teste: invulnerável, sala única, classe escolhida manualmente. */
  sandbox?: boolean;
  /**
   * Modo teste com análise por frequência (sem stems de IA): mantém a classe
   * escolhida "acesa" e usa um metrônomo de 0,5 s quando o canal cala. Com stems
   * reais (IA) isso é desligado: a classe só age quando o instrumento toca.
   */
  sandboxMetronome?: boolean;
}

function emptyCounts(): Record<ChannelId, number> {
  return { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
}

function emptyAbilities(): Record<AbilityId, boolean> {
  return { dash: false, doubleJump: false, glide: false };
}

export function createPlatformGame(timeline: Timeline, opts: PlatformOptions = {}): PlatformState {
  const seed = opts.seed ?? 0x5eed;
  const sandbox = opts.sandbox ?? false;
  const world = generateWorld(timeline, seed);
  const sig = signatureOf(timeline);
  return {
    world,
    timeline,
    roomIndex: 0,
    time: 0,
    status: 'playing',
    player: {
      x: 90,
      y: GROUND_Y,
      vx: 0,
      vy: 0,
      onGround: true,
      coyote: 0,
      jumpBuffer: 0,
      airJumps: 0,
      facing: 1,
      aimX: 1,
      aimY: 0,
      shootAnim: 0,
      hp: P_PLAYER_HP,
      maxHp: P_PLAYER_HP,
      invuln: 0,
      hitFlash: 0,
      fireCd: 0,
      dashT: 0,
      dashReady: true,
      dashDirX: 1,
      dashDirY: 0,
      charge: 0,
      swingAng: 0,
      gliding: false,
      safeX: 90,
      safeY: GROUND_Y,
    },
    // A INVESTIDA (dash, Shift) é habilidade básica: funciona desde o início, em qualquer modo.
    // Salto Vocal e Planar são sigilos guardados nas salas 1 e 2; no laboratório já vem tudo.
    abilities: sandbox
      ? { dash: true, doubleJump: true, glide: true }
      : { ...emptyAbilities(), dash: true },
    enemies: [],
    bullets: [],
    pending: [],
    blastShots: [],
    shocks: [],
    bossHazards: [],
    events: [],
    stats: {
      score: 0,
      kills: 0,
      killsByClass: emptyCounts(),
      shotsFired: 0,
      hits: 0,
      damageTaken: 0,
      roomsVisited: 1,
      relics: 0,
    },
    combo: 0,
    comboTimer: 0,
    classCounts: emptyCounts(),
    visited: world.rooms.map((_, i) => i === 0),
    nextId: 1,
    nextSpawnIn: sandbox ? 0.6 : 1.0,
    gateHintCd: 0,
    prevMusicTime: 0,
    signature: sig.cls,
    vocalSignature: sig.vocal,
    sandbox,
    sandboxClass: null,
    sandboxMetronome: opts.sandboxMetronome ?? true,
    rng: createRng((seed ^ 0xa5a5a5) >>> 0),
    seed,
  };
}

// ---------- consultas de mundo ----------

export function currentRoom(state: PlatformState): RoomDef {
  return state.world.rooms[state.roomIndex]!;
}

export function isGateLocked(state: PlatformState, room: RoomDef = currentRoom(state)): boolean {
  return room.gate !== null && !state.abilities[room.gate];
}

/** Retângulo sólido do portal trancado (ou null se aberto/inexistente). */
export function gateBarrier(state: PlatformState, room: RoomDef = currentRoom(state)): Rect | null {
  if (!isGateLocked(state, room)) return null;
  return { x: room.width - 46, y: 0, w: GATE_W, h: ROOM_H };
}

/** Caixa do jogador [x0, x1, y0, y1]. */
export function playerBox(p: PPlayer): { x0: number; x1: number; y0: number; y1: number } {
  return { x0: p.x - P_PLAYER_W / 2, x1: p.x + P_PLAYER_W / 2, y0: p.y - P_PLAYER_H, y1: p.y };
}

// ---------- batidas (onsets) de cada canal ----------

/** Horizonte das próximas batidas (s): cobre o golpe pesado que espera uma batida forte. */
const BEAT_LOOKAHEAD = 2.2;

/** Metrônomo do modo teste: um pulso a cada 0,5 s (120 BPM). */
const LAB_BEAT = 0.5;
const LAB_BEAT_CACHE = new WeakMap<Timeline, Partial<Record<ChannelId, Beat[]>>>();

/**
 * Batidas do laboratório: as batidas reais do canal + um metrônomo de 0,5 s nas
 * lacunas (onde o canal fica calado por mais de ~0,6 s). Assim a classe escolhida
 * no modo teste nunca fica parada numa seção sem o instrumento dela.
 */
function labBeatsOf(timeline: Timeline, c: ChannelId): Beat[] {
  let cache = LAB_BEAT_CACHE.get(timeline);
  if (!cache) {
    cache = {};
    LAB_BEAT_CACHE.set(timeline, cache);
  }
  const cached = cache[c];
  if (cached) return cached;
  const real = beatsOf(timeline, c);
  const out: Beat[] = [];
  let ri = 0;
  const dur = timeline.duration;
  for (let k = 0; ; k++) {
    const t = 0.25 + k * LAB_BEAT;
    if (t >= dur - 1e-4) break;
    while (ri < real.length && real[ri]!.t < t - 0.32) {
      out.push(real[ri]!);
      ri++;
    }
    const near = ri < real.length && real[ri]!.t <= t + 0.32;
    if (near) {
      out.push(real[ri]!);
      ri++;
    } else {
      // metrônomo do laboratório: batida sintética FORTE (0,8) para o moveset inteiro aparecer
      out.push({ t, strength: 0.8 });
    }
  }
  while (ri < real.length) {
    out.push(real[ri]!);
    ri++;
  }
  out.sort((a, b) => a.t - b.t);
  cache[c] = out;
  return out;
}

const RHYTHM = new RhythmReader();

/**
 * Batidas deste passo. A música INTEIRA é o relógio do mundo: elas vêm do ponto em que a
 * faixa está tocando, não do trecho temático da sala. O resultado é reaproveitado no passo seguinte.
 */
function rhythmFor(state: PlatformState, prev: number, now: number): RhythmStep {
  const lab = state.sandbox && state.sandboxMetronome ? state.sandboxClass : null;
  return RHYTHM.read(
    (c) => (c === lab ? labBeatsOf(state.timeline, c) : beatsOf(state.timeline, c)),
    state.timeline.duration,
    prev,
    now,
    BEAT_LOOKAHEAD,
  );
}

/**
 * A música pulou (aba congelada, som travado): o que estava marcado para uma batida que já
 * passou é desmarcado, e cada um remarca na próxima batida de verdade.
 */
export function resyncMusic(state: PlatformState): void {
  for (const e of state.enemies) if (e.act === 'windup') cancelWindup(e);
  state.pending = [];
  if (state.boss) {
    state.bossHazards = state.bossHazards.filter((h) => h.live);
    state.boss.act = null;
  }
}

// ---------- colisão ----------

function moveX(b: { x: number; y: number }, halfW: number, height: number, dx: number, solids: Rect[], extra: Rect | null): boolean {
  b.x += dx;
  let hit = false;
  const top = b.y - height;
  const bottom = b.y;
  for (let i = 0; i <= solids.length; i++) {
    const s = i < solids.length ? solids[i]! : extra;
    if (!s) continue;
    if (b.x + halfW <= s.x || b.x - halfW >= s.x + s.w) continue;
    if (bottom <= s.y + 0.001 || top >= s.y + s.h - 0.001) continue;
    if (dx > 0) b.x = s.x - halfW;
    else if (dx < 0) b.x = s.x + s.w + halfW;
    else b.x = b.x < s.x + s.w / 2 ? s.x - halfW : s.x + s.w + halfW;
    hit = true;
  }
  return hit;
}

interface MoveYResult {
  landedSolid: boolean;
  landedOneway: boolean;
  hitCeil: boolean;
}

function moveY(
  b: { x: number; y: number },
  halfW: number,
  height: number,
  dy: number,
  solids: Rect[],
  oneways: Rect[],
  extra: Rect | null,
): MoveYResult {
  const prevBottom = b.y;
  b.y += dy;
  const res: MoveYResult = { landedSolid: false, landedOneway: false, hitCeil: false };
  const left = b.x - halfW;
  const right = b.x + halfW;
  for (let i = 0; i <= solids.length; i++) {
    const s = i < solids.length ? solids[i]! : extra;
    if (!s) continue;
    if (right <= s.x || left >= s.x + s.w) continue;
    const top = b.y - height;
    const bottom = b.y;
    if (bottom <= s.y || top >= s.y + s.h) continue;
    if (dy >= 0) {
      b.y = s.y;
      res.landedSolid = true;
    } else {
      b.y = s.y + s.h + height;
      res.hitCeil = true;
    }
  }
  if (dy > 0) {
    for (const p of oneways) {
      if (right <= p.x + 1 || left >= p.x + p.w - 1) continue;
      if (prevBottom <= p.y + 0.6 && b.y >= p.y) {
        b.y = p.y;
        res.landedOneway = true;
      }
    }
  }
  return res;
}

function circleHitsRects(cx: number, cy: number, r: number, rects: Rect[], extra: Rect | null): boolean {
  for (let i = 0; i <= rects.length; i++) {
    const s = i < rects.length ? rects[i]! : extra;
    if (!s) continue;
    const nx = clamp(cx, s.x, s.x + s.w);
    const ny = clamp(cy, s.y, s.y + s.h);
    const dx = cx - nx;
    const dy = cy - ny;
    if (dx * dx + dy * dy <= r * r) return true;
  }
  return false;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function moveToward(v: number, target: number, maxDelta: number): number {
  if (v < target) return Math.min(target, v + maxDelta);
  if (v > target) return Math.max(target, v - maxDelta);
  return v;
}

function solidUnder(room: RoomDef, x: number, y: number, margin: number): boolean {
  for (const s of room.solids) {
    if (Math.abs(s.y - y) > 1.5) continue;
    if (x >= s.x + margin && x <= s.x + s.w - margin) return true;
  }
  return false;
}

/** Há piso (sólido ou plataforma) em `x` com topo em `yBot`? (usado por ondas rasteiras) */
function supportedAt(room: RoomDef, x: number, yBot: number, tol = 12): boolean {
  for (const s of room.solids) {
    if (x >= s.x && x <= s.x + s.w && Math.abs(yBot - s.y) < tol) return true;
  }
  for (const pl of room.platforms) {
    if (x >= pl.x && x <= pl.x + pl.w && Math.abs(yBot - pl.y) < tol) return true;
  }
  return false;
}

// ---------- passo da simulação ----------

/**
 * Um passo fixo da simulação de plataforma.
 * `musicTime` é a posição atual na música (segundos) — define canais ativos e as batidas.
 */
export function stepPlatform(state: PlatformState, dt: number, input: PlatformInput, musicTime: number): void {
  state.events = [];
  if (state.status !== 'playing') {
    state.prevMusicTime = musicTime;
    return;
  }
  state.time += dt;
  let frame = frameAt(state.timeline, musicTime);
  if (state.sandbox && state.sandboxMetronome && state.sandboxClass) {
    // laboratório: a classe escolhida fica sempre "acesa" (no ritmo real ou no metrônomo)
    const c = state.sandboxClass;
    frame = {
      ...frame,
      active: { ...frame.active, [c]: true },
      intensity: { ...frame.intensity, [c]: Math.max(frame.intensity[c], 0.62) },
    };
  }
  const section = sectionAt(state.timeline, musicTime);
  const prev = state.prevMusicTime;
  state.prevMusicTime = musicTime;
  updatePlayer(state, dt, input);
  if (checkDeath(state)) return;
  if (state.status !== 'playing') return;
  if (state.boss) {
    // modo boss: sem spawner; quem age é o CHEFE (a música) e os instrumentos dele
    updateBoss(state, dt, frame, musicTime, prev);
  } else {
    updateSpawner(state, dt, frame, section.mix, section.label);
  }
  updateEnemies(state, dt, frame, musicTime, prev);
  if (checkDeath(state)) return;
  updateBullets(state, dt);
  if (checkDeath(state)) return;
  updateBlastShots(state, dt);
  if (state.status !== 'playing') return;
  updateShocks(state, dt);
  if (checkDeath(state)) return;
  decay(state, dt);
}

function checkDeath(state: PlatformState): boolean {
  if (state.status !== 'dead') return false;
  if (!state.events.some((e) => e.type === 'lose')) state.events.push({ type: 'lose' });
  return true;
}

function updatePlayer(state: PlatformState, dt: number, input: PlatformInput): void {
  const p = state.player;
  const room = currentRoom(state);
  const solids = room.solids;
  const barrier = gateBarrier(state, room);

  p.invuln = Math.max(0, p.invuln - dt);
  p.fireCd = Math.max(0, p.fireCd - dt);
  p.hitFlash = Math.max(0, p.hitFlash - dt);
  p.shootAnim = Math.max(0, p.shootAnim - dt);
  p.charge = Math.min(1, p.charge + dt / P_CHARGE_TIME);
  state.gateHintCd = Math.max(0, state.gateHintCd - dt);

  // mira livre (mouse)
  const ax = input.aimX - p.x;
  const ay = input.aimY - (p.y - 24);
  const alen = Math.hypot(ax, ay);
  if (alen > 1e-3) {
    p.aimX = ax / alen;
    p.aimY = ay / alen;
  }

  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (dir !== 0 && p.dashT <= 0) p.facing = dir;

  p.jumpBuffer = input.jumpPressed ? P_JUMP_BUFFER : Math.max(0, p.jumpBuffer - dt);

  // Investida (Shift): na direção das setas/direcionais apertadas (8 direções).
  // Sem nenhuma direcional apertada, investe para onde está olhando (facing).
  if (input.dashPressed && state.abilities.dash && p.dashReady && p.dashT <= 0) {
    const vy = (input.down ? 1 : 0) - (input.up ? 1 : 0);
    let ddx = dir;
    let ddy = vy;
    if (ddx === 0 && ddy === 0) ddx = p.facing;
    const dlen = Math.hypot(ddx, ddy) || 1;
    p.dashDirX = ddx / dlen;
    p.dashDirY = ddy / dlen;
    p.dashT = P_DASH_TIME;
    p.dashReady = false;
    p.invuln = Math.max(p.invuln, P_DASH_INVULN);
    p.vy = 0;
    p.vx = 0;
    p.gliding = false;
    state.events.push({ type: 'dash', x: p.x, y: p.y - 22, dx: p.dashDirX, dy: p.dashDirY });
  }

  // Salto (e Salto Vocal no ar)
  if (p.jumpBuffer > 0 && p.dashT <= 0) {
    if (p.onGround || p.coyote > 0) {
      p.vy = -P_JUMP_V;
      p.onGround = false;
      p.coyote = 0;
      p.jumpBuffer = 0;
      state.events.push({ type: 'jump', x: p.x, y: p.y });
    } else if (state.abilities.doubleJump && p.airJumps > 0) {
      p.airJumps--;
      p.vy = -P_JUMP_V * 0.92;
      p.jumpBuffer = 0;
      state.events.push({ type: 'jump', x: p.x, y: p.y, double: true });
    }
  }

  // Planar (sigilo do Synth): segurar pulo caindo
  p.gliding = state.abilities.glide && !p.onGround && p.dashT <= 0 && input.jumpHeld && p.vy > 20;

  // salto variável: soltar cedo corta o impulso
  if (!input.jumpHeld && p.vy < -P_JUMP_V * 0.45 && p.dashT <= 0) p.vy = -P_JUMP_V * 0.45;

  const dashing = p.dashT > 0;
  if (dashing) {
    // percorre exatamente P_DASH_DIST em P_DASH_TIME: no último passo parcial a
    // velocidade é escalada para sobrar só o tempo restante da investida
    const activeT = Math.min(dt, p.dashT);
    p.dashT = Math.max(0, p.dashT - dt);
    const scale = dt > 0 ? activeT / dt : 0;
    p.vx = p.dashDirX * P_DASH_SPEED * scale;
    p.vy = p.dashDirY * P_DASH_SPEED * scale;
  } else {
    const target = dir * P_MOVE_SPEED;
    const accel = (p.onGround ? P_ACCEL_GROUND : P_ACCEL_AIR) * dt;
    p.vx = moveToward(p.vx, target, accel);
    if (p.gliding) p.vy = Math.min(p.vy + P_GLIDE_ACCEL * dt, P_GLIDE_FALL);
    else p.vy = Math.min(p.vy + P_GRAVITY * dt, P_MAX_FALL);
  }

  // eixo X
  const hitX = moveX(p, P_PLAYER_W / 2, P_PLAYER_H, p.vx * dt, solids, barrier);
  if (hitX) {
    if (dashing) {
      p.dashT = 0;
      p.vy = 0;
    }
    if (barrier && room.gate && input.right && p.x + P_PLAYER_W / 2 >= barrier.x - 1.5 && state.gateHintCd <= 0) {
      state.gateHintCd = 1.6;
      state.events.push({ type: 'gate', x: barrier.x, y: p.y - 80, ability: room.gate });
    }
    p.vx = 0;
  }

  // eixo Y (pulado durante a investida horizontal: ela flutua na altura)
  if (!dashing) {
    const wasGround = p.onGround;
    p.onGround = false;
    const prevVy = p.vy;
    const res = moveY(p, P_PLAYER_W / 2, P_PLAYER_H, p.vy * dt, solids, room.platforms, barrier);
    if (res.landedSolid || res.landedOneway) {
      if (!wasGround && prevVy > 280) state.events.push({ type: 'land', x: p.x, y: p.y, vy: prevVy });
      p.vy = 0;
      p.onGround = true;
      p.airJumps = state.abilities.doubleJump ? 1 : 0;
      if (res.landedSolid && solidUnder(room, p.x, p.y, 26) && p.x > 40 && p.x < room.width - 40) {
        p.safeX = p.x;
        p.safeY = p.y;
      }
    } else if (res.hitCeil) {
      p.vy = 0;
    }
  } else if (p.dashDirY !== 0) {
    // investida para cima/baixo/diagonal: desloca em Y com colisão (sem gravidade)
    const wasGround = p.onGround;
    p.onGround = false;
    const vyNow = p.vy;
    const res = moveY(p, P_PLAYER_W / 2, P_PLAYER_H, p.vy * dt, solids, room.platforms, barrier);
    if (res.landedSolid || res.landedOneway) {
      if (!wasGround && vyNow > 280) state.events.push({ type: 'land', x: p.x, y: p.y, vy: vyNow });
      p.vy = 0;
      p.onGround = true;
      p.dashT = 0;
      p.airJumps = state.abilities.doubleJump ? 1 : 0;
      if (res.landedSolid && solidUnder(room, p.x, p.y, 26) && p.x > 40 && p.x < room.width - 40) {
        p.safeX = p.x;
        p.safeY = p.y;
      }
    } else if (res.hitCeil) {
      p.vy = 0;
      p.dashT = 0;
    }
  }

  // fim da investida (sem bater na parede): sai com um resto de velocidade horizontal
  if (dashing && p.dashT <= 0 && !hitX) {
    p.vx = p.dashDirX * P_MOVE_SPEED;
    p.vy = 0;
  }

  // Quicar no CHEFE: caindo em cima do corpo (parte de cima do círculo), o jogador
  // dá um impulso para cima e recupera a investida e o salto duplo.
  if (state.boss && p.vy > 0) {
    const b = state.boss;
    const topZone = b.y - b.radius * 0.98;
    if (
      p.y >= topZone - 10 &&
      p.y <= b.y - b.radius * 0.2 &&
      Math.abs(p.x - b.x) <= b.radius * 0.85
    ) {
      p.vy = -P_STOMP_V;
      p.onGround = false;
      p.dashT = 0;
      p.dashReady = true;
      p.airJumps = state.abilities.doubleJump ? 1 : 0;
      p.gliding = false;
      state.events.push({ type: 'stomp', x: p.x, y: topZone });
    }
  }

  // tocar o chão recarrega a investida (não há recarga por tempo)
  if (p.onGround) p.dashReady = true;

  // coyote time
  p.coyote = p.onGround ? P_COYOTE : Math.max(0, p.coyote - dt);

  // caiu num vão
  if (p.y > ROOM_H + 90) {
    p.x = p.safeX;
    p.y = p.safeY;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    p.dashT = 0;
    p.dashReady = true;
    p.gliding = false;
    if (!state.sandbox) {
      state.events.push({ type: 'pit', x: p.x, y: p.y });
      damagePlayer(state, P_PIT_DAMAGE, p.x, false);
      p.invuln = Math.max(p.invuln, 1.0);
      if (state.status === 'dead') return;
    }
  }

  // golpe de espada (livre, sem relação com o beat): X = na direção em que olha
  // (facing); mouse = na direção da mira do cursor.
  if ((input.attack || input.shoot) && p.fireCd <= 0 && p.dashT <= 0) {
    p.fireCd = P_SWORD_CD;
    p.shootAnim = P_SWORD_ANIM;
    const cx = p.x;
    const cy = p.y - P_PLAYER_H / 2;
    const aimAng = input.shoot ? Math.atan2(p.aimY, p.aimX) : p.facing >= 0 ? 0 : Math.PI;
    p.swingAng = aimAng;
    let hitAny = false;
    for (const e of state.enemies) {
      if (e.hp <= 0) continue;
      // ponto mais próximo do inimigo em relação ao centro do golpe
      const nx = clamp(cx, e.x - e.w / 2, e.x + e.w / 2);
      const ny = clamp(cy, e.y - e.h, e.y);
      const ddx = nx - cx;
      const ddy = ny - cy;
      const dist = Math.hypot(ddx, ddy);
      let inArc = false;
      if (dist <= P_SWORD_RANGE) {
        inArc = dist <= 1e-3 || Math.abs(angleDiff(Math.atan2(ddy, ddx), aimAng)) <= P_SWORD_ARC;
      }
      if (!inArc) {
        // inimigos grandes: aceita se o centro está no arco e perto o bastante
        const ex = e.x - cx;
        const ey = e.y - e.h / 2 - cy;
        const ed = Math.hypot(ex, ey);
        inArc =
          ed <= P_SWORD_RANGE + Math.min(e.w, e.h) * 0.45 &&
          Math.abs(angleDiff(Math.atan2(ey, ex), aimAng)) <= P_SWORD_ARC;
      }
      if (!inArc) continue;
      // empurrão curto na direção do golpe
      e.ivx += Math.cos(aimAng) * 210;
      if (e.flying) e.ivy += Math.sin(aimAng) * 150;
      damageEnemy(state, e, P_SWORD_DAMAGE, nx, ny);
      hitAny = true;
    }
    // no modo boss a espada fere o próprio CHEFE (corpo circular)
    if (state.boss && state.boss.invuln <= 0) {
      const b = state.boss;
      const bx0 = clamp(cx, b.x - b.radius * 0.9, b.x + b.radius * 0.9);
      const by0 = clamp(cy, b.y - b.radius * 0.9, b.y + b.radius * 0.9);
      const bdx = bx0 - cx;
      const bdy = by0 - cy;
      const bd = Math.hypot(bdx, bdy);
      const inArcB =
        bd <= P_SWORD_RANGE &&
        (bd <= 1e-3 || Math.abs(angleDiff(Math.atan2(bdy, bdx), aimAng)) <= P_SWORD_ARC + 0.12);
      if (inArcB) {
        damageBoss(state, P_SWORD_DAMAGE, bx0, by0);
        hitAny = true;
        if (state.status !== 'playing') return;
      }
    }
    // a lâmina também corta projéteis inimigos no arco
    for (const b of state.bullets) {
      if (b.friendly || b.life <= 0) continue;
      const bx = b.x - cx;
      const by = b.y - cy;
      const bd = Math.hypot(bx, by);
      if (bd > P_SWORD_RANGE + b.radius) continue;
      if (bd > 6 && Math.abs(angleDiff(Math.atan2(by, bx), aimAng)) > P_SWORD_ARC) continue;
      b.life = 0;
      if (b.cls) state.events.push({ type: 'hit', x: b.x, y: b.y, cls: b.cls });
    }
    // no modo boss a lâmina também corta os orbes de vibrato do Vocal
    for (const h of state.bossHazards) {
      if (h.kind !== 'orb' || !h.live || h.life <= 0) continue;
      const hx = h.x - cx;
      const hy = h.y - cy;
      const hd = Math.hypot(hx, hy);
      if (hd > P_SWORD_RANGE + h.hw) continue;
      if (hd > 6 && Math.abs(angleDiff(Math.atan2(hy, hx), aimAng)) > P_SWORD_ARC) continue;
      h.life = 0;
      hitAny = true;
      state.events.push({ type: 'hit', x: h.x, y: h.y, cls: h.cls });
    }
    state.stats.shotsFired++;
    if (hitAny) state.stats.hits++;
    state.events.push({ type: 'sword', x: cx, y: cy, angle: aimAng, hit: hitAny });
  }

  // EXPLOSÃO CARREGADA (C): com a barra cheia, dispara um leque de projéteis na
  // direção em que o jogador está olhando (facing). Cada projétil vai até a parede
  // lateral (mirando pontos espalhados pela altura da parede) e só estoura lá;
  // no caminho fere inimigos/chefe e limpa projéteis/orbes.
  if (input.blastPressed && p.charge >= 1 && p.dashT <= 0) {
    p.charge = 0;
    const dirX = p.facing >= 0 ? 1 : -1;
    const roomNow = currentRoom(state);
    const wallX = dirX > 0 ? roomNow.width : 0;
    const ox = p.x + dirX * 16;
    const oy = p.y - P_PLAYER_H / 2;
    for (let i = 0; i < P_BLAST_COUNT; i++) {
      const t = P_BLAST_COUNT > 1 ? i / (P_BLAST_COUNT - 1) : 0.5;
      const ty = P_BLAST_FAN_TOP + (P_BLAST_FAN_BOTTOM - P_BLAST_FAN_TOP) * t;
      const dx = wallX - ox;
      const dy = ty - oy;
      const len = Math.hypot(dx, dy) || 1;
      state.blastShots.push({
        x: ox,
        y: oy,
        vx: (dx / len) * P_BLAST_SPEED,
        vy: (dy / len) * P_BLAST_SPEED,
        radius: P_BLAST_RADIUS,
        damage: P_BLAST_DAMAGE,
        dirX,
        wallX,
        hitIds: [],
        hitBoss: false,
        hitAny: false,
        age: 0,
        seed: i * 1.7 + (dirX > 0 ? 0 : 2.3),
      });
    }
    state.events.push({
      type: 'blast',
      x: ox,
      y: oy,
      angle: dirX > 0 ? 0 : Math.PI,
      radius: P_BLAST_BURST_RADIUS * 0.75,
      hit: false,
    });
  }

  // sigilo da sala
  const relic = room.relic;
  if (relic && room.relicPos && !state.abilities[relic]) {
    const rp = room.relicPos;
    if (Math.hypot(p.x - rp.x, p.y - 24 - rp.y) < 42) {
      state.abilities[relic] = true;
      state.stats.relics++;
      state.stats.score += 150;
      p.hp = Math.min(p.maxHp, p.hp + 25);
      if (relic === 'doubleJump') p.airJumps = 1;
      state.events.push({ type: 'relic', x: rp.x, y: rp.y, ability: relic });
    }
  }

  // saídas (no modo teste o jogador fica na sala-laboratório, sem portais)
  if (state.sandbox) {
    p.x = clamp(p.x, 24, room.width - 70);
    if (p.x <= 24 && p.vx < 0) p.vx = 0;
    if (p.x >= room.width - 70 && p.vx > 0) p.vx = 0;
    return;
  }
  // arena do chefe: uma tela só, sem portais/salas — as paredes seguram o jogador
  if (state.boss) {
    const lo = 24;
    const hi = room.width - 24;
    p.x = clamp(p.x, lo, hi);
    if (p.x <= lo && p.vx < 0) p.vx = 0;
    if (p.x >= hi && p.vx > 0) p.vx = 0;
    return;
  }
  if (p.x > room.width - 6) {
    if (room.gate === null || state.abilities[room.gate]) {
      if (state.roomIndex + 1 >= state.world.rooms.length) {
        state.status = 'won';
        state.events.push({ type: 'win' });
        return;
      }
      enterRoom(state, state.roomIndex + 1, 'left');
      return;
    }
  }
  if (p.x < 6 && state.roomIndex > 0) {
    enterRoom(state, state.roomIndex - 1, 'right');
    return;
  }
  if (state.roomIndex === 0 && p.x < 24) {
    p.x = 24;
    if (p.vx < 0) p.vx = 0;
  }
}

/** Troca de sala: limpa inimigos/projéteis, posiciona o jogador e registra o evento. */
export function enterRoom(state: PlatformState, index: number, from: 'left' | 'right'): void {
  const room = state.world.rooms[index];
  if (!room) return;
  state.roomIndex = index;
  state.visited[index] = true;
  state.stats.roomsVisited = state.visited.reduce((acc, v) => acc + (v ? 1 : 0), 0);
  state.enemies = [];
  state.bullets = [];
  state.pending = [];
  state.blastShots = [];
  state.shocks = [];
  state.bossHazards = [];
  state.classCounts = emptyCounts();
  state.nextSpawnIn = 1.0;
  state.gateHintCd = 0;
  // o relógio da música NÃO reinicia ao trocar de sala: a faixa inteira continua tocando
  const p = state.player;
  p.x = from === 'left' ? 30 : room.width - 30;
  p.y = GROUND_Y;
  p.vx = 0;
  p.vy = 0;
  p.onGround = true;
  p.coyote = 0;
  p.jumpBuffer = 0;
  p.dashT = 0;
  p.dashReady = true;
  p.gliding = false;
  p.invuln = Math.max(p.invuln, 0.8);
  p.safeX = p.x;
  p.safeY = GROUND_Y;
  state.events.push({ type: 'room', index, from });
}

// ---------- spawner ----------

export function maxRoomEnemies(room: RoomDef): number {
  return clamp(Math.round(5 + room.energy * 5), 5, 10);
}

/** Ritmo do spawner vem da música tocando agora (energia e seção da faixa). */
function spawnInterval(energy: number, label: SectionLabel): number {
  const base = 2.2 - 1.25 * energy;
  const factor = label === 'respiro' ? 1.35 : label === 'pulso' ? 1.1 : label === 'ataque' ? 0.95 : 0.8;
  return Math.max(0.45, base * factor);
}

function chooseEnemyClass(
  state: PlatformState,
  mix: Record<ChannelId, number>,
  intensity: Record<ChannelId, number>,
  active: Record<ChannelId, boolean>,
): ChannelId | null {
  const items: ChannelId[] = [];
  const weights: number[] = [];
  for (const c of CHANNEL_IDS) {
    const isSig = c === state.signature;
    // teto de 3 por classe (4 para a assinatura): movesets legíveis, sem enxurrada
    const cap = Math.min(isSig ? 4 : 3, ENEMIES[c].maxAlive);
    if (state.classCounts[c] >= cap) continue;
    if (!active[c]) continue;
    items.push(c);
    // o peso vem da seção da música que está tocando agora (o que domina a faixa)
    let w = (mix[c] + 0.05) * (0.25 + intensity[c]);
    if (isSig) w *= 2.4; // a classe assinatura é a mais característica da música
    weights.push(w);
  }
  return pickWeighted(state.rng, items, weights);
}

function updateSpawner(
  state: PlatformState,
  dt: number,
  frame: Frame,
  mix: Record<ChannelId, number>,
  label: SectionLabel,
): void {
  if (state.sandbox) {
    // laboratório: sem spawner natural; repõe a classe escolhida quando ela morre
    if (state.sandboxClass && state.enemies.length === 0) {
      state.nextSpawnIn -= dt;
      if (state.nextSpawnIn <= 0) {
        spawnSandboxEnemy(state);
        state.nextSpawnIn = 0.9;
      }
    }
    return;
  }
  state.nextSpawnIn -= dt;
  if (state.nextSpawnIn > 0) return;
  state.nextSpawnIn = 0;
  const room = currentRoom(state);
  if (state.enemies.length >= maxRoomEnemies(room)) {
    state.nextSpawnIn = 0.3;
    return;
  }
  const cls = chooseEnemyClass(state, mix, frame.intensity, frame.active);
  if (!cls) {
    state.nextSpawnIn = 0.2;
    return;
  }
  spawnEnemy(state, room, cls);
  const spread = 0.8 + state.rng() * 0.4;
  state.nextSpawnIn = spawnInterval(frame.energy, label) * spread;
}

/** Cria um inimigo com o moveset zerado (também usado por testes). */
export function makeEnemy(state: PlatformState, cls: ChannelId, x: number, y: number): PEnemy {
  const def = ENEMIES[cls];
  const box = ENEMY_BOX[cls];
  const elite = !state.sandbox && cls === state.signature;
  const scale = elite ? 1.12 : 1;
  const hp = elite ? Math.round(def.hp * 1.65) : def.hp;
  return {
    id: state.nextId++,
    cls,
    x,
    y,
    w: box.w * scale,
    h: box.h * scale,
    vx: 0,
    vy: 0,
    ivx: 0,
    ivy: 0,
    airVx: 0,
    hp,
    maxHp: hp,
    active: false,
    intensity: 0,
    age: 0,
    grounded: !box.fly,
    flying: box.fly,
    contactCd: 0,
    hitFlash: 0,
    facing: state.player.x >= x ? 1 : -1,
    phase: state.rng() * Math.PI * 2,
    orbitDir: state.rng() < 0.5 ? -1 : 1,
    homeX: x,
    homeY: y,
    elite,
    act: 'idle',
    move: null,
    actT: 0,
    actDur: 0,
    beatSeq: 0,
    moveSeq: 0,
    beatPulse: 0,
    charge: 0,
    slamPending: false,
    rushVx: 0,
    rushVy: 0,
    rushT: 0,
    rushHome: 0,
    intent: '',
    intentWhy: '',
    lastMove: null,
    beatAge: 0,
  };
}

/** X do chão sólido mais próximo de `x` (para pousos/decolagens fora de vãos). */
function groundXFor(room: RoomDef, x: number, halfW: number): number {
  const lo = halfW + 14;
  const hi = room.width - halfW - 14;
  let bestX = clamp(x, lo, hi);
  if (solidUnder(room, bestX, GROUND_Y, halfW + 4)) return bestX;
  let bestDist = Infinity;
  for (const s of room.solids) {
    if (Math.abs(s.y - GROUND_Y) > 1) continue;
    const x0 = s.x + halfW + 8;
    const x1 = s.x + s.w - halfW - 8;
    if (x1 < x0) continue;
    const cand = clamp(bestX, x0, x1);
    const d = Math.abs(cand - bestX);
    if (d < bestDist) {
      bestDist = d;
      bestX = cand;
    }
  }
  return bestX;
}

function spawnSandboxEnemy(state: PlatformState): void {
  const cls = state.sandboxClass;
  if (!cls) return;
  const room = currentRoom(state);
  const box = ENEMY_BOX[cls];
  const x = groundXFor(room, room.width * 0.68, box.w / 2);
  const y = box.fly ? GROUND_Y - 190 : GROUND_Y;
  const e = makeEnemy(state, cls, x, y);
  state.enemies.push(e);
  state.classCounts[cls]++;
  state.events.push({ type: 'spawn', x, y: y - box.h / 2, cls });
}

/** Modo teste: escolhe a ÚNICA classe exibida (null = nenhuma) e a (re)coloca na sala. */
export function setSandboxClass(state: PlatformState, cls: ChannelId | null): void {
  if (!state.sandbox) return;
  state.sandboxClass = cls;
  state.enemies = [];
  state.bullets = [];
  state.pending = [];
  state.blastShots = [];
  state.shocks = [];
  state.classCounts = emptyCounts();
  state.nextSpawnIn = 0.6;
  if (cls) spawnSandboxEnemy(state);
}

function spawnEnemy(state: PlatformState, room: RoomDef, cls: ChannelId): void {
  const box = ENEMY_BOX[cls];
  const rng = state.rng;
  const p = state.player;
  let pool = room.spawns.filter((s) => s.air === box.fly);
  const far = pool.filter((s) => Math.hypot(s.x - p.x, s.y - 24 - (p.y - 22)) > 260);
  if (far.length > 0) pool = far;
  if (pool.length === 0) pool = room.spawns;
  if (pool.length === 0) return;
  const s = pool[Math.floor(rng() * pool.length) % pool.length]!;
  let x = clamp(s.x + randRange(rng, -14, 14), 26, room.width - 26);
  let y = s.y;
  if (box.fly) {
    x = clamp(x, 30, room.width - 70);
    y = clamp(y, box.h + 30, GROUND_Y - 60);
  } else if (s.air) {
    y = GROUND_Y;
  }
  const enemy = makeEnemy(state, cls, x, y);
  state.enemies.push(enemy);
  state.classCounts[cls]++;
  state.events.push({ type: 'spawn', x, y: y - box.h / 2, cls });
}

// ---------- moveset rítmico dos inimigos ----------

interface MoveCtx {
  state: PlatformState;
  room: RoomDef;
  p: PPlayer;
  dt: number;
  t: number;
  frame: Frame;
  rhythm: RhythmStep;
}

/** Antecedência do telegrafo (windup) de cada golpe, em segundos antes da batida. */
/** Telegrafo do golpe (tabela em movesetConfig.ts). */
export function moveLead(move: EnemyMove): number {
  return MOVE_LEAD[move];
}

/** Visão do mundo que a IA usa para decidir (ver movesetConfig.ts / enemyBrains.ts). */
function brainView(e: PEnemy, p: PPlayer, seq: number): BrainView {
  return {
    cls: e.cls,
    ex: e.x,
    ey: e.y - e.h / 2,
    px: p.x,
    py: p.y - P_PLAYER_H / 2,
    grounded: e.grounded,
    flying: e.flying,
    seq,
    playerAir: !p.onGround,
    lastMove: e.lastMove,
  };
}

/** Desiste do golpe avisado e devolve o passo da frase: a próxima batida tenta o mesmo golpe. */
function cancelWindup(e: PEnemy): void {
  e.act = 'idle';
  e.move = null;
  e.actT = 0;
  e.charge = 0;
  e.moveSeq = Math.max(0, e.moveSeq - 1);
}

/**
 * Tempo de voo (s) de um golpe aéreo: se houver uma batida do canal na faixa [lo, hi], o
 * impacto cai nela. Sem isso só a decolagem era musical e o estrondo soava solto.
 */
function landOnBeat(ctx: MoveCtx, c: ChannelId, normal: number, lo: number, hi: number): number {
  let best = normal;
  let bestDist = Infinity;
  for (const u of ctx.rhythm.upcoming[c]) {
    if (u.in < lo) continue;
    if (u.in > hi) break;
    const d = Math.abs(u.in - normal);
    if (d < bestDist) {
      bestDist = d;
      best = u.in;
    }
  }
  return best;
}

function setRecover(e: PEnemy, dur: number): void {
  e.act = 'recover';
  e.actT = dur;
  e.actDur = dur;
  e.move = null;
  e.charge = 0;
}

function setStrike(e: PEnemy, move: EnemyMove, dur: number): void {
  e.act = 'strike';
  e.move = move;
  e.actT = dur;
  e.actDur = dur;
  e.charge = 0;
}

function aimAt(p: PPlayer, x: number, y: number): { nx: number; ny: number } {
  const dx = p.x - x;
  const dy = p.y - P_PLAYER_H / 2 - y;
  const len = Math.hypot(dx, dy) || 1;
  return { nx: dx / len, ny: dy / len };
}

function enemyBullet(
  state: PlatformState,
  cls: ChannelId,
  kind: BulletKind,
  x: number,
  y: number,
  vx: number,
  vy: number,
  radius: number,
  damage: number,
  life: number,
): void {
  state.bullets.push({ x, y, vx, vy, radius, life, damage, friendly: false, cls, kind });
}

/** Ponto X do chão onde o slam do Basser vai cair (o telegrafo usa o mesmo alvo). */
export function basserSlamTargetX(state: PlatformState, e: PEnemy): number {
  const room = currentRoom(state);
  const p = state.player;
  return groundXFor(room, clamp(p.x, 40, room.width - 40), e.w / 2 + 6);
}

/** Ponto X onde o salto-slam do Drummer vai pousar (sempre no MESMO piso, nunca num vão). */
export function slamJumpTargetX(state: PlatformState, e: PEnemy): number {
  const room = currentRoom(state);
  return safeGroundX(room, e.x, e.y, state.player.x, e.w / 2 + 4);
}

/** Executa o golpe no instante da batida. */
function fireMove(ctx: MoveCtx, e: PEnemy): void {
  const move = e.move;
  if (!move) return;
  e.lastMove = move;
  const { state, p, room } = ctx;
  const dx = p.x - e.x;
  const dir = dx >= 0 ? 1 : -1;
  e.facing = dir;
  const def = ENEMIES[e.cls];
  const cx = e.x;
  const cy = e.y - e.h / 2;
  // a classe assinatura da música é a mais forte: dano extra (e leques maiores)
  const dmgMul = e.elite ? 1.2 : 1;

  switch (move) {
    case 'hop': {
      // Drummer: pulinho de groove em cada batida, avançando para cima do jogador
      if (e.grounded) {
        e.vy = -270;
        // perto da beirada o pulinho é mais vertical (não pula para o vão)
        e.ivx += dir * 65 * ledgeScale(room, e, dir);
        e.grounded = false;
      }
      setRecover(e, 0.1);
      break;
    }
    case 'roll': {
      // Drummer: rola pelo chão na direção do jogador (investida rasteira)
      if (e.grounded) {
        e.rushVx = dir * 470;
        e.rushVy = 0;
        e.rushT = 0.3;
        e.rushHome = 0;
      }
      state.events.push({ type: 'rush', x: cx, y: e.y - 8, cls: 'drummer' });
      setRecover(e, 0.34);
      break;
    }
    case 'slamJump': {
      // Drummer (3º ataque): salta mirando o jogador, mas pousa sempre no mesmo piso
      // (o alvo é limitado à beirada se o jogador estiver do outro lado de um vão)
      const tx = slamJumpTargetX(state, e);
      const airT = landOnBeat(ctx, 'drummer', 0.63, 0.48, 0.8);
      // airVx decai exp(-0,7t): divide pela distância que 1 px/s percorre no voo para pousar em tx
      e.airVx = clamp(((tx - e.x) * 0.7) / (1 - Math.exp(-0.7 * airT)), -620, 620);
      e.vy = (-P_GRAVITY * airT) / 2;
      e.grounded = false;
      e.slamPending = true;
      setStrike(e, 'slamJump', 1.2);
      break;
    }
    case 'bassShot': {
      // Basser no chão: orbe de grave mirado no jogador (projétil real)
      const { nx, ny } = aimAt(p, cx, cy);
      enemyBullet(state, 'basser', 'bass', cx + nx * 22, cy + ny * 22, nx * 300, ny * 300, 10, 10 * dmgMul, 3.2);
      e.ivx += nx * 70 * ledgeScale(room, e, nx >= 0 ? 1 : -1);
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'basser' });
      setRecover(e, 0.18);
      break;
    }
    case 'wave': {
      // Basser no chão: onda sub rasteira que corre pelo piso
      spawnWave(state, e, dir);
      setRecover(e, 0.26);
      break;
    }
    case 'takeoff': {
      // Basser: decola e passa a perseguir o jogador em voo livre
      e.moveSeq = 0;
      e.flying = true;
      e.grounded = false;
      e.slamPending = false;
      e.rushVx = dir * 150;
      e.rushVy = -430;
      e.rushT = 0.3;
      e.rushHome = 0;
      e.ivx = 0;
      e.ivy = 0;
      state.events.push({ type: 'takeoff', x: cx, y: e.y, cls: 'basser' });
      setRecover(e, 0.2);
      break;
    }
    case 'airVolley': {
      // Basser em voo: rajada de orbes mirados (2; 3 na classe assinatura)
      const { nx, ny } = aimAt(p, cx, cy);
      const base = Math.atan2(ny, nx);
      const offs = e.elite ? [-0.26, 0, 0.26] : [-0.14, 0.14];
      for (const off of offs) {
        const a = base + off;
        enemyBullet(
          state,
          'basser',
          'bass',
          cx + Math.cos(a) * 20,
          cy + Math.sin(a) * 20,
          Math.cos(a) * 330,
          Math.sin(a) * 330,
          9,
          9 * dmgMul,
          3.0,
        );
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'basser' });
      setRecover(e, 0.26);
      break;
    }
    case 'bassSlam': {
      // Basser em voo: mergulha até o chão perto do jogador; o pouso solta onda de choque
      e.moveSeq = 0;
      const tx = basserSlamTargetX(state, e);
      const dy = GROUND_Y - e.y;
      if (dy <= 14) {
        e.flying = false;
        e.grounded = true;
        e.y = GROUND_Y;
        e.vy = 0;
        spawnSlam(state, e);
        break;
      }
      const T = landOnBeat(ctx, 'basser', clamp(dy / 680, 0.2, 0.62), Math.max(0.2, dy / 860), 0.7);
      e.flying = false;
      e.grounded = false;
      e.vy = dy / T;
      e.airVx = clamp((tx - e.x) / T, -520, 520);
      e.ivx = 0;
      e.ivy = 0;
      e.rushT = 0;
      e.rushHome = 0;
      e.slamPending = true;
      setStrike(e, 'bassSlam', T + 0.3);
      state.events.push({ type: 'rush', x: cx, y: cy, cls: 'basser' });
      break;
    }
    case 'slash': {
      // Guiter: investida + arco de power chord
      const sy = cy - 8;
      e.ivx += dir * 400 * ledgeScale(room, e, dir);
      enemyBullet(state, 'guiter', 'slash', cx + dir * 34, sy, dir * 130, 0, 22, 11 * dmgMul, 0.16);
      state.events.push({ type: 'slash', x: cx + dir * 26, y: sy, dir, finisher: false, cls: 'guiter' });
      setRecover(e, 0.22);
      break;
    }
    case 'risingSlash': {
      // Guiter: corte ascendente quando o jogador está acima
      if (e.grounded) {
        e.vy = -570;
        e.grounded = false;
      }
      const lsUp = ledgeScale(room, e, dir);
      e.airVx = dir * 230 * lsUp;
      e.ivx += dir * 90 * lsUp;
      enemyBullet(state, 'guiter', 'slash', cx + dir * 14, cy - 16, dir * 110, -250, 23, 12 * dmgMul, 0.22);
      state.events.push({ type: 'slash', x: cx + dir * 14, y: cy - 10, dir, finisher: false, cls: 'guiter' });
      setRecover(e, 0.3);
      break;
    }
    case 'leapSlash': {
      // Guiter: salta em arco na direção do jogador e corta no ar
      if (e.grounded) {
        // salta em direção ao jogador, mas o pouso fica no MESMO piso (não pula vão)
        const tx = safeGroundX(room, e.x, e.y, e.x + clamp(dx, -300, 300), e.w / 2 + 6);
        e.airVx = clamp((tx - e.x) / 0.43, -360, 360); // subida+descida ~0,51 s com arrasto 0,7
        e.vy = -540;
        e.grounded = false;
      }
      const { nx, ny } = aimAt(p, cx, cy);
      enemyBullet(state, 'guiter', 'slash', cx + nx * 22, cy + ny * 22, nx * 360, ny * 360, 19, 12 * dmgMul, 0.26);
      state.events.push({
        type: 'slash',
        x: cx + nx * 20,
        y: cy + ny * 20,
        dir: nx >= 0 ? 1 : -1,
        finisher: false,
        cls: 'guiter',
      });
      setRecover(e, 0.3);
      break;
    }
    case 'finisher': {
      // Guiter (3º ataque): crescente de dissonância que voa e empurra
      const fy = cy - 10;
      e.ivx += dir * 440 * ledgeScale(room, e, dir);
      enemyBullet(state, 'guiter', 'chord', cx + dir * 36, fy, dir * 430, 0, 19, 14 * dmgMul, 0.62);
      state.events.push({ type: 'slash', x: cx + dir * 30, y: fy, dir, finisher: true, cls: 'guiter' });
      setRecover(e, 0.38);
      break;
    }
    case 'note': {
      // Synth: uma nota mirada, disparada na batida
      const { nx, ny } = aimAt(p, cx, cy);
      enemyBullet(state, 'synth', 'note', cx + nx * 18, cy + ny * 18, nx * 235, ny * 235, 6, def.shotDamage * dmgMul, 4.2);
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'synth' });
      setRecover(e, 0.16);
      break;
    }
    case 'chordFan': {
      // Synth (4º ataque): acorde em leque (5 notas; 7 na classe assinatura)
      const { nx, ny } = aimAt(p, cx, cy);
      const base = Math.atan2(ny, nx);
      const offs = e.elite ? [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6] : [-0.46, -0.23, 0, 0.23, 0.46];
      for (const off of offs) {
        const a = base + off;
        enemyBullet(
          state,
          'synth',
          'note',
          cx + Math.cos(a) * 18,
          cy + Math.sin(a) * 18,
          Math.cos(a) * 215,
          Math.sin(a) * 215,
          6,
          8 * dmgMul,
          4.2,
        );
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'synth' });
      setRecover(e, 0.4);
      break;
    }
    case 'flyBy': {
      // Synth (5º ataque): rasante em linha reta atravessando a posição do jogador
      const { nx, ny } = aimAt(p, cx, cy);
      e.rushVx = nx * 460;
      e.rushVy = ny * 460;
      e.rushT = 0.36;
      e.rushHome = 0;
      state.events.push({ type: 'rush', x: cx, y: cy, cls: 'synth' });
      state.events.push({ type: 'slash', x: cx, y: cy, dir: nx >= 0 ? 1 : -1, finisher: false, cls: 'synth' });
      setRecover(e, 0.28);
      break;
    }
    case 'dive': {
      // Vocal: bote em linha reta com MIRA ANTECIPADA (onde o jogador vai estar em ~0,16 s)
      const lead = 0.16;
      const ddx = p.x + clamp(p.vx, -320, 320) * lead - cx;
      const ddy = p.y - P_PLAYER_H / 2 + clamp(p.vy, -420, 420) * lead - cy;
      const dl = Math.hypot(ddx, ddy) || 1;
      const nx = ddx / dl;
      const ny = ddy / dl;
      e.rushVx = nx * 480;
      e.rushVy = ny * 480;
      e.rushT = 0.3;
      e.rushHome = 0;
      setRecover(e, 0.1);
      state.events.push({ type: 'rush', x: cx, y: cy, cls: 'vox' });
      state.events.push({ type: 'slash', x: cx, y: cy, dir: nx >= 0 ? 1 : -1, finisher: false, cls: 'vox' });
      break;
    }
    case 'vibrato': {
      // Vocal (3º ataque): rajada de notas agudas em leque (3; 5 na classe assinatura)
      const { nx, ny } = aimAt(p, cx, cy);
      const base = Math.atan2(ny, nx);
      const offs = e.elite ? [-0.5, -0.25, 0, 0.25, 0.5] : [-0.3, 0, 0.3];
      for (const off of offs) {
        const a = base + off;
        enemyBullet(
          state,
          'vox',
          'vibrato',
          cx + Math.cos(a) * 14,
          cy + Math.sin(a) * 14,
          Math.cos(a) * 265,
          Math.sin(a) * 265,
          5,
          7 * dmgMul,
          2.6,
        );
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'vox' });
      setRecover(e, 0.34);
      break;
    }
    case 'swoop': {
      // Vocal (4º ataque): rasante que curva atrás do jogador (também com mira antecipada)
      const lead = 0.12;
      const ddx = p.x + clamp(p.vx, -320, 320) * lead - cx;
      const ddy = p.y - P_PLAYER_H / 2 + clamp(p.vy, -420, 420) * lead - cy;
      const dl = Math.hypot(ddx, ddy) || 1;
      const nx = ddx / dl;
      const ny = ddy / dl;
      e.rushVx = nx * 420;
      e.rushVy = ny * 420;
      e.rushT = 0.44;
      e.rushHome = 0.3;
      setRecover(e, 0.22);
      state.events.push({ type: 'rush', x: cx, y: cy, cls: 'vox' });
      state.events.push({ type: 'slash', x: cx, y: cy, dir: nx >= 0 ? 1 : -1, finisher: false, cls: 'vox' });
      break;
    }
    case 'staccato': {
      // Piano: nota curta e certeira mirada no jogador (2 notas na classe assinatura)
      const { nx, ny } = aimAt(p, cx, cy);
      const base = Math.atan2(ny, nx);
      const offs = e.elite ? [-0.1, 0.1] : [0];
      for (const off of offs) {
        const a = base + off;
        enemyBullet(
          state,
          'piano',
          'note',
          cx + Math.cos(a) * 18,
          cy + Math.sin(a) * 18,
          Math.cos(a) * 340,
          Math.sin(a) * 340,
          6,
          9 * dmgMul,
          2.2,
        );
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'piano' });
      setRecover(e, 0.16);
      break;
    }
    case 'glissando': {
      // Piano: desliza pelo chão na direção do jogador (investida rasteira, para em parede/beirada)
      if (e.grounded) {
        e.rushVx = dir * 520;
        e.rushVy = 0;
        e.rushT = 0.34;
        e.rushHome = 0;
      }
      state.events.push({ type: 'rush', x: cx, y: e.y - 8, cls: 'piano' });
      setRecover(e, 0.32);
      break;
    }
    case 'arpeggio': {
      // Piano (4º ataque): arpejo em leque (5 notas; 7 na classe assinatura), subindo de tom
      const { nx, ny } = aimAt(p, cx, cy);
      const base = Math.atan2(ny, nx);
      // leque abre para CIMA a partir da mira (arpejo ascendente): não desperdiça notas no chão.
      // Em coordenadas de tela (y para baixo), "para cima" é diminuir o ângulo quando mira à direita.
      const upSign = Math.cos(base) >= 0 ? -1 : 1;
      const mags = e.elite ? [0, 0.13, 0.26, 0.39, 0.52, 0.65, 0.78] : [0, 0.15, 0.3, 0.45, 0.6];
      // ARPEJO EM ESCADA: uma nota por subdivisão do andamento (~60 ms), não todas de uma vez
      const step = subdivision(state.timeline, 0.05);
      for (let k = 0; k < mags.length; k++) {
        const a = base + mags[k]! * upSign;
        const sp = 270 + k * 14;
        state.pending.push({
          x: cx + Math.cos(a) * 18,
          y: cy + Math.sin(a) * 18,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          radius: 6,
          life: 3.8,
          damage: 8 * dmgMul,
          cls: 'piano',
          kind: 'note',
          delay: k * step,
        });
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'piano' });
      setRecover(e, 0.4);
      break;
    }
  }
}

/** Projéteis inimigos no ar, na fila ou prometidos por um aviso em andamento. */
function airLoad(state: PlatformState): number {
  let n = state.pending.length;
  for (const b of state.bullets) if (!b.friendly && b.life > 0) n++;
  for (const e of state.enemies) if (e.act === 'windup' && e.move) n += MOVE_SHOTS[e.move] ?? 0;
  return n;
}

/** Onda de choque do pouso de um slam (Drummer no slamJump; Basser no bassSlam). */
function spawnSlam(state: PlatformState, e: PEnemy): void {
  const big = e.cls === 'basser';
  const maxR = big ? 195 : 175;
  const dmg = Math.round((big ? 14 : 12) * (e.elite ? 1.2 : 1));
  const ring: PShock = {
    x: e.x,
    y: e.y,
    r: 16,
    maxR,
    speed: 380,
    life: 0.5,
    maxLife: 0.5,
    damage: dmg,
    color: ENEMIES[e.cls].color,
    hit: false,
    cls: e.cls,
  };
  state.shocks.push(ring);
  state.events.push({ type: 'slam', x: e.x, y: e.y, radius: maxR, cls: e.cls });
  setRecover(e, big ? 0.5 : 0.42);
}

function spawnWave(state: PlatformState, e: PEnemy, dir: number): void {
  const y = e.y - 20;
  const x = e.x + dir * (e.w / 2 + 8);
  enemyBullet(state, 'basser', 'wave', x, y, dir * 275, 0, 20, 8, 3.4);
  state.events.push({ type: 'enemyShoot', x: e.x + dir * (e.w / 2), y, cls: 'basser' });
}

// ---------- atualização dos inimigos ----------

function groundAhead(room: RoomDef, e: PEnemy, dir: number): boolean {
  const probeX = e.x + dir * (e.w / 2 + 12);
  if (probeX < 0 || probeX > room.width) return false;
  for (const s of room.solids) {
    if (probeX >= s.x && probeX <= s.x + s.w && Math.abs(e.y - s.y) < 6) return true;
  }
  for (const p of room.platforms) {
    if (probeX >= p.x && probeX <= p.x + p.w && Math.abs(e.y - p.y) < 6) return true;
  }
  return false;
}

// ---------- noção de ambiente: beira de vão / piso seguro ----------

/** Intervalo seguro [lo, hi] do piso (sólido ou plataforma) em que o inimigo está, já descontando meia largura. */
function floorSpanFor(room: RoomDef, x: number, y: number, halfW: number): { lo: number; hi: number } | null {
  const spanOf = (sx: number, sw: number): { lo: number; hi: number } => {
    const lo = sx + halfW + 8;
    const hi = sx + sw - halfW - 8;
    if (hi < lo) {
      const mid = sx + sw / 2;
      return { lo: mid, hi: mid };
    }
    return { lo, hi };
  };
  for (const s of room.solids) {
    if (Math.abs(s.y - y) > 1.5) continue;
    if (x >= s.x && x <= s.x + s.w) return spanOf(s.x, s.w);
  }
  for (const p of room.platforms) {
    if (Math.abs(p.y - y) > 1.5) continue;
    if (x >= p.x && x <= p.x + p.w) return spanOf(p.x, p.w);
  }
  return null;
}

/** X seguro mais próximo de `targetX` dentro do MESMO piso em que o inimigo está (não pula vãos). */
function safeGroundX(room: RoomDef, fromX: number, fromY: number, targetX: number, halfW: number): number {
  const span = floorSpanFor(room, fromX, fromY, halfW);
  if (!span) return groundXFor(room, targetX, halfW);
  return clamp(targetX, span.lo, span.hi);
}

/** Quanto de impulso horizontal cabe na direção `dir` antes da beirada (0 = na beirada, 1 = tem >= 48px). */
function ledgeScale(room: RoomDef, e: PEnemy, dir: number): number {
  const span = floorSpanFor(room, e.x, e.y, e.w / 2);
  if (!span) return 0;
  const edge = dir > 0 ? span.hi : span.lo;
  return clamp(Math.abs(edge - e.x) / 48, 0, 1);
}

/** Antecedência (s) com que o inimigo desperta para a próxima frase do canal. */
const WAKE_LEAD = 0.55;

function updateEnemies(state: PlatformState, dt: number, frame: Frame, musicTime: number, prevTime: number): void {
  const room = currentRoom(state);
  const barrier = gateBarrier(state, room);
  const p = state.player;
  const rhythm = rhythmFor(state, prevTime, musicTime);

  for (const e of state.enemies) {
    const def = ENEMIES[e.cls];
    e.age += dt;
    e.contactCd = Math.max(0, e.contactCd - dt);
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    e.beatPulse = Math.max(0, e.beatPulse - dt * 5);
    e.intensity = frame.intensity[e.cls];
    // acorda um instante ANTES da frase do instrumento: sem isso a primeira batida dela
    // nunca teria aviso e passaria em branco
    const nextUp = rhythm.upcoming[e.cls][0];
    e.active =
      frame.active[e.cls] ||
      (nextUp !== undefined && nextUp.in <= WAKE_LEAD && frameAt(state.timeline, nextUp.beat.t).active[e.cls]);
    const i = e.intensity;

    const ex = e.x;
    const ey = e.y - e.h / 2;
    const dx = p.x - ex;
    const dy = p.y - P_PLAYER_H / 2 - ey;
    const dir = dx >= 0 ? 1 : -1;
    const ctx: MoveCtx = { state, room, p, dt, t: musicTime, frame, rhythm };

    // ----- ritmo: timers, batidas e telegrafo (tudo congela se o canal calar) -----
    if (e.active) {
      if (e.act === 'windup') {
        e.actT -= dt;
        e.charge = e.actDur > 0 ? clamp(1 - e.actT / e.actDur, 0, 1) : 1;
        if (e.actT <= 0 && e.move) fireMove(ctx, e);
      } else if (e.act === 'strike' || e.act === 'recover') {
        e.actT -= dt;
        if (e.actT <= 0) {
          e.act = 'idle';
          e.actT = 0;
          e.move = null;
          e.charge = 0;
        }
      }
      // investidas/botes (roll, takeoff, flyBy, dive, swoop): duram rushT segundos
      if (e.rushT > 0) {
        e.rushT = Math.max(0, e.rushT - dt);
        if (e.rushHome > 0) {
          // curva do swoop: reorienta o vetor de investida na direção do jogador
          e.rushHome = Math.max(0, e.rushHome - dt);
          const sp = Math.hypot(e.rushVx, e.rushVy) || 1;
          const cur = Math.atan2(e.rushVy, e.rushVx);
          let diff = Math.atan2(dy, dx) - cur;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const na = cur + clamp(diff, -5.2 * dt, 5.2 * dt);
          e.rushVx = Math.cos(na) * sp;
          e.rushVy = Math.sin(na) * sp;
        }
        if (e.rushT <= 0) e.rushHome = 0;
      }

      // batidas que tocaram neste passo (contam o compasso e acendem o pulso visual)
      e.beatAge += dt;
      const freshBeats = rhythm.fresh[e.cls]!;
      for (let bi = 0; bi < freshBeats.length; bi++) {
        e.beatSeq++;
        e.beatPulse = 1;
        e.beatAge = 0;
      }

      // telegrafo: a IA (movesetConfig.ts → enemyBrains.ts) escolhe O GOLPE conforme
      // a situação; o ritmo do canal decide QUANDO (a próxima batida que deixa pelo
      // menos `lead` segundos de telegrafo; dispara quando actT zera, na batida)
      if (e.act === 'idle') {
        e.intent = MOVESET[e.cls].pathLabel;
        e.intentWhy = '';
      }
      let move: EnemyMove | null = null;
      let why = '';
      let windupIn = 0;
      if (e.act === 'idle') {
        const wanted = chooseMoveAI(brainView(e, p, e.moveSeq + 1));
        const shots = wanted.move === 'rest' ? 0 : (MOVE_SHOTS[wanted.move] ?? 0);
        if (shots > 0 && airLoad(state) + shots > AIR_BUDGET) {
          wanted.move = 'rest';
          wanted.why = 'ar cheio de projéteis';
        }
        const up = rhythm.upcoming[e.cls]!;
        if (wanted.move === 'rest') {
          // RESPIRO da frase: na próxima batida consome o slot SEM atacar (pausa visível)
          const next = up[0];
          if (next && next.in <= 0.15) {
            e.moveSeq++;
            e.act = 'recover';
            e.actT = 0.3;
            e.actDur = 0.3;
            e.move = null;
            e.charge = 0;
            e.intent = 'respiro';
            e.intentWhy = wanted.why;
          }
        } else {
          // A IA lê a batida: força do onset (pesado espera batida forte) e intervalo
          // até a próxima (batida rápida → alternativa leve). Ver movesetConfig.BEAT.
          const picked = pickBeatForMove(up, e.beatSeq, wanted.move);
          if (picked) {
            move = picked.move;
            why = picked.note ? `${wanted.why} · ${picked.note}` : wanted.why;
            windupIn = picked.in;
          }
        }
      }
      // golpes de chão só saem com os pés no chão (espera o pouso do hop/salto)
      if (move === 'slamJump' || move === 'roll' || move === 'glissando') {
        if (!e.grounded) move = null;
      }
      if (move === 'takeoff' || move === 'wave' || move === 'bassShot') {
        if (!e.grounded) move = null;
      }
      if (move === 'bassSlam' || move === 'airVolley') {
        if (!e.flying) move = null;
      }
      if (move) {
        e.act = 'windup';
        e.move = move;
        e.moveSeq++;
        e.actT = windupIn;
        e.actDur = windupIn;
        e.charge = 0;
        e.intent = move;
        e.intentWhy = why;
      }
    } else if (e.act === 'windup') {
      // o canal calou no meio do aviso: a batida não vem mais
      cancelWindup(e);
    }

    // ----- locomoção (o CAMINHO de cada classe vem de movesetConfig.ts → path) -----
    // bx/by = velocidade de "patrulha" (só com canal ativo); impulsos ivx/ivy persistem com atrito.
    const rushing = e.rushT > 0 && e.active;
    let bx = 0;
    let by = 0;
    if (e.active) {
      const path: PathTuning = MOVESET[e.cls].path;
      const pcy = p.y - P_PLAYER_H / 2;
      // "groove": anda em pulso com a batida — move na fração `groove` do ciclo e PARA até a
      // próxima batida (andando, parando, andando… como quem canta). Sem batidas à vista, anda.
      let inGroove = true;
      if (path.groove !== undefined && path.groove < 1) {
        const nextBeat = rhythm.upcoming[e.cls]![0];
        const period = nextBeat ? e.beatAge + nextBeat.in : Infinity;
        inGroove = !Number.isFinite(period) || e.beatAge <= period * path.groove;
      }
      if (e.flying) {
        // voadores: órbita em volta do jogador + altitude alvo + recuo (kite/predador/bombardeiro)
        if (e.cls === 'basser') e.facing = dir;
        if (!rushing && inGroove) {
          const mul = e.act === 'idle' ? 1 : e.act === 'windup' ? 0.35 : 0.6;
          const sp = (path.speed + 50 * i) * mul;
          const orbit = path.orbit ?? 170;
          const rate = path.orbitRate ?? 0.9;
          const hover = path.hoverAbove ?? 60;
          const wob = path.wobble ?? 50;
          const pdx = p.x - e.x;
          const pdy = pcy - ey;
          const distC = Math.hypot(pdx, pdy);
          if (path.retreat !== undefined && distC < path.retreat) {
            // jogador colou: foge na direção oposta (kiting)
            const inv = distC > 1e-3 ? 1 / distC : 0;
            bx = -pdx * inv * sp * 1.8;
            by = -pdy * inv * sp * 1.8;
          } else {
            const ang = e.age * rate * e.orbitDir + e.phase;
            const tx = p.x + Math.cos(ang) * orbit;
            const ty = pcy - hover + Math.sin(ang * 1.15) * wob;
            bx = clamp((tx - e.x) * 2.1, -sp, sp);
            by = clamp((ty - ey) * 2.1, -sp * 0.9, sp * 0.9);
          }
        }
      } else {
        // chão: perseguir direto (Drummer/Basser), footsies (Guiter) ou banda + troca de lado (Piano)
        if (e.cls !== 'guiter' || e.act === 'idle' || e.act === 'windup') e.facing = dir;
        // anda em idle e também durante a recuperação (mais devagar) — só o RESPIRO é pausa parada
        const canStep = e.act === 'idle' || (e.act === 'recover' && e.intent !== 'respiro');
        if (canStep && e.grounded && inGroove) {
          const keepMin = path.keepMin ?? 0;
          const keepMax = path.keepMax ?? 0;
          let moveDir = 0;
          if (keepMax > 0) {
            if (dx > keepMax) moveDir = 1;
            else if (dx < -keepMax) moveDir = -1;
            else if (keepMin > 0 && dx > 0 && dx < keepMin) moveDir = -1; // perto demais: recua
            else if (keepMin > 0 && dx < 0 && dx > -keepMin) moveDir = 1;
          } else {
            moveDir = dir; // persegue direto
          }
          const stepMul = e.act === 'recover' ? 0.6 : 1;
          if (moveDir !== 0 && groundAhead(room, e, moveDir)) bx = moveDir * (path.speed + 40 * i) * stepMul;
        }
      }
    }

    // impulso com atrito (persiste se o canal calar)
    const drag = Math.exp(-dt * 5.5);
    e.ivx *= drag;
    e.ivy *= drag;
    if (Math.abs(e.ivx) < 3) e.ivx = 0;
    if (Math.abs(e.ivy) < 3) e.ivy = 0;
    const impulse = Math.hypot(e.ivx, e.ivy);

    if (e.flying) {
      // --- voo livre (Synth e Vocal sempre; Basser enquanto está no ar) ---
      if (e.active || impulse > 4) {
        if (rushing) {
          e.vx = e.rushVx;
          e.vy = e.rushVy;
        } else {
          e.vx = bx + e.ivx;
          e.vy = by + e.ivy;
        }
        e.x += e.vx * dt;
        e.y += e.vy * dt;
        const minX = e.w / 2 + 18;
        let maxX = room.width - e.w / 2 - 18;
        if (barrier) maxX = Math.min(maxX, barrier.x - 4 - e.w / 2);
        if (e.x < minX) {
          e.x = minX;
          e.ivx = Math.abs(e.ivx) * 0.4;
          if (rushing) e.rushVx = Math.abs(e.rushVx) * 0.45;
        } else if (e.x > maxX) {
          e.x = maxX;
          e.ivx = -Math.abs(e.ivx) * 0.4;
          if (rushing) e.rushVx = -Math.abs(e.rushVx) * 0.45;
        }
        const minY = e.h + 24;
        const maxY = GROUND_Y - 6;
        if (e.y < minY) {
          e.y = minY;
          if (rushing) {
            e.rushVy = Math.abs(e.rushVy) * 0.45;
            e.rushHome = 0;
          }
        } else if (e.y > maxY) {
          e.y = maxY;
          if (rushing) {
            e.rushVy = -Math.abs(e.rushVy) * 0.45;
            e.rushHome = 0;
          }
        }
        e.grounded = false;
      }
    } else {
      // --- chão (Drummer, Guiter e Basser enquanto está pousado) ---
      const awake = e.active || !e.grounded || Math.abs(e.ivx) > 4;
      if (awake) {
        const wasGrounded = e.grounded;
        if (!e.grounded) {
          e.vy = Math.min(e.vy + P_GRAVITY * dt, P_MAX_FALL);
          e.airVx *= Math.exp(-dt * 0.7);
        }
        // beira de vão: qualquer inimigo de chão para na beirada (rolando, andando ou escorregando)
        if (rushing && e.grounded && !groundAhead(room, e, e.rushVx >= 0 ? 1 : -1)) {
          e.rushT = 0;
        }
        const steer = e.active ? bx : 0;
        if (e.grounded) {
          e.vx = rushing ? e.rushVx + e.ivx : steer + e.ivx;
        } else {
          const airSteer = e.active && e.act === 'idle' ? steer : 0;
          e.vx = airSteer + e.airVx + e.ivx;
        }
        if (e.grounded && Math.abs(e.vx) > 0.01 && !groundAhead(room, e, e.vx > 0 ? 1 : -1)) {
          // não anda para fora do piso: cancela o que empurraria para o vão
          const outward = e.vx > 0 ? 1 : -1;
          e.vx = 0;
          if (e.rushT > 0) e.rushT = 0;
          if (e.ivx * outward > 0) e.ivx = 0;
          if (e.airVx * outward > 0) e.airVx = 0;
        }
        const hitWall = moveX(e, e.w / 2, e.h, e.vx * dt, room.solids, barrier);
        if (hitWall) {
          e.ivx = 0;
          e.airVx = 0;
          e.vx = 0;
          if (e.rushT > 0) e.rushT = 0;
        }
        if (wasGrounded && supportedAt(room, e.x, e.y, 2.5)) {
          // continua apoiado no piso em que estava (sem "piscar" entre grounded e ar)
          e.grounded = true;
          e.vy = 0;
          e.airVx = 0;
        } else {
          if (wasGrounded) e.vy = 0; // andou para fora de uma beirada: começa a cair
          e.grounded = false;
          const res = moveY(e, e.w / 2, e.h, e.vy * dt, room.solids, room.platforms, barrier);
          if (res.landedSolid || res.landedOneway) {
            e.vy = 0;
            e.airVx = 0;
            e.grounded = true;
            e.x = clamp(e.x, e.w / 2 + 2, room.width - e.w / 2 - 2);
            // pouso de slam (Drummer slamJump / Basser bassSlam)
            if (e.slamPending && !wasGrounded) {
              e.slamPending = false;
              spawnSlam(state, e);
            }
          } else if (res.hitCeil) {
            e.vy = 0;
          }
        }
        // rede de segurança: se um inimigo de chão acabar caindo num vão (empurrão, etc.),
        // volta para o piso sólido mais próximo em vez de sumir no buraco
        if (e.y > GROUND_Y + 40) {
          e.x = groundXFor(room, e.x, e.w / 2);
          e.y = GROUND_Y;
          e.vx = 0;
          e.vy = 0;
          e.ivx = 0;
          e.ivy = 0;
          e.airVx = 0;
          e.rushT = 0;
          e.rushHome = 0;
          e.slamPending = false;
          e.grounded = true;
          continue;
        }
        e.x = clamp(e.x, e.w / 2 + 2, room.width - e.w / 2 - 2);
      }
    }

    // ----- dano de contato: só quando o canal está ativo, em impulso forte ou em bote/corte aéreo -----
    const danger =
      e.active ||
      impulse > 140 ||
      (!e.flying && !e.grounded) ||
      e.rushT > 0;
    if (def.contactDamage > 0 && danger && e.contactCd <= 0 && p.invuln <= 0) {
      const pb = playerBox(p);
      const el = e.x - e.w / 2;
      const er = e.x + e.w / 2;
      const et = e.y - e.h;
      const eb = e.y;
      if (pb.x0 < er && pb.x1 > el && pb.y0 < eb && pb.y1 > et) {
        e.contactCd = 0.8;
        const dmg = Math.round(def.contactDamage * (e.elite ? 1.2 : 1));
        damagePlayer(state, dmg, e.x);
        if (state.status === 'dead') return;
      }
    }
  }
}

// ---------- projéteis e ondas de choque ----------

/** Diferença angular assinada em (-π, π]. */
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Aplica dano a um inimigo: hit flash, evento de acerto, morte, combo e pontuação. */
function damageEnemy(state: PlatformState, e: PEnemy, damage: number, hx: number, hy: number): void {
  e.hp -= damage;
  e.hitFlash = 0.14;
  state.events.push({ type: 'hit', x: hx, y: hy, cls: e.cls });
  if (e.hp <= 0) {
    state.stats.kills++;
    state.stats.killsByClass[e.cls]++;
    state.combo++;
    state.comboTimer = 2.2;
    const mult = 1 + 0.5 * Math.min(6, Math.floor(state.combo / 5));
    const gain = Math.round(ENEMIES[e.cls].score * mult);
    state.stats.score += gain;
    state.events.push({ type: 'kill', x: e.x, y: e.y - e.h / 2, cls: e.cls, gain });
  }
}

function updateBullets(state: PlatformState, dt: number): void {
  // tiros agendados (arpejo em escada do Piano): quando o atraso zera, viram balas
  if (state.pending.length > 0) {
    const still: PPendingShot[] = [];
    for (const s of state.pending) {
      s.delay -= dt;
      if (s.delay <= 0) {
        state.bullets.push({
          x: s.x,
          y: s.y,
          vx: s.vx,
          vy: s.vy,
          radius: s.radius,
          life: s.life,
          damage: s.damage,
          friendly: false,
          cls: s.cls,
          kind: s.kind,
        });
      } else {
        still.push(s);
      }
    }
    state.pending = still;
  }
  const room = currentRoom(state);
  const barrier = gateBarrier(state, room);
  const p = state.player;
  for (const b of state.bullets) {
    if (b.life <= 0) continue;
    const isWave = b.kind === 'wave';
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.life -= dt;
    if (b.life <= 0 || b.x < -40 || b.x > room.width + 40 || b.y < -90 || b.y > ROOM_H + 110) {
      b.life = 0;
      continue;
    }
    if (isWave) {
      // ondas rasteiras: morrem em parede/portal ou ao chegar na beirada de um vão
      const sx = b.vx >= 0 ? 1 : -1;
      if (circleHitsRects(b.x + sx * b.radius * 0.9, b.y - 6, 6, room.solids, barrier)) {
        b.life = 0;
        continue;
      }
      if (!supportedAt(room, b.x + sx * b.radius * 0.6, b.y + b.radius) && !supportedAt(room, b.x, b.y + b.radius)) {
        b.life = 0;
        continue;
      }
    } else if (circleHitsRects(b.x, b.y, b.radius, room.solids, barrier)) {
      b.life = 0;
      continue;
    }

    if (b.friendly) {
      for (const e of state.enemies) {
        if (e.hp <= 0) continue;
        const el = e.x - e.w / 2;
        const er = e.x + e.w / 2;
        const et = e.y - e.h;
        const eb = e.y;
        const cxp = clamp(b.x, el, er);
        const cyp = clamp(b.y, et, eb);
        const ddx = b.x - cxp;
        const ddy = b.y - cyp;
        const rr = b.radius + 1;
        if (ddx * ddx + ddy * ddy > rr * rr) continue;
        state.stats.hits++;
        damageEnemy(state, e, b.damage, b.x, b.y);
        b.life = 0;
        break;
      }
    } else if (p.invuln <= 0) {
      // círculo contra a caixa do jogador
      const nx = clamp(b.x, p.x - P_PLAYER_W / 2, p.x + P_PLAYER_W / 2);
      const ny = clamp(b.y, p.y - P_PLAYER_H, p.y);
      const ddx = b.x - nx;
      const ddy = b.y - ny;
      if (ddx * ddx + ddy * ddy <= b.radius * b.radius) {
        b.life = 0;
        damagePlayer(state, b.damage, b.x);
        if (state.status === 'dead') return;
      }
    }
  }
  state.bullets = state.bullets.filter((b) => b.life > 0);
}

/**
 * Rajada da explosão carregada (C): cada projétil viaja em linha reta pela sala,
 * fere inimigos/chefe (uma vez cada, atravessando) e apaga projéteis/orbes no
 * caminho; só estoura ao bater na lateral (limite da sala, sólido ou portal).
 */
function updateBlastShots(state: PlatformState, dt: number): void {
  if (state.blastShots.length === 0) return;
  const room = currentRoom(state);
  const barrier = gateBarrier(state, room);
  const alive: PBlastShot[] = [];
  for (const s of state.blastShots) {
    s.age += dt;
    let burst = false;
    let bx = s.x;
    let by = s.y;
    const stepDist = Math.hypot(s.vx, s.vy) * dt;
    const steps = Math.max(1, Math.ceil(stepDist / 9));
    const sdt = dt / steps;
    for (let k = 0; k < steps && !burst; k++) {
      const nx = s.x + s.vx * sdt;
      const ny = s.y + s.vy * sdt;
      // a) parede lateral da sala: estoura exatamente na lateral
      if (s.dirX > 0 ? nx + s.radius >= s.wallX : nx - s.radius <= s.wallX) {
        bx = s.wallX;
        by = clamp(ny, 0, ROOM_H);
        burst = true;
        break;
      }
      // b) sólido/portal trancado no caminho: estoura onde bateu
      if (circleHitsRects(nx, ny, s.radius, room.solids, barrier)) {
        bx = s.x;
        by = s.y;
        burst = true;
        break;
      }
      s.x = nx;
      s.y = ny;

      // c) inimigos: atravessa, ferindo cada um uma vez
      for (const e of state.enemies) {
        if (e.hp <= 0 || s.hitIds.includes(e.id)) continue;
        const cxp = clamp(s.x, e.x - e.w / 2, e.x + e.w / 2);
        const cyp = clamp(s.y, e.y - e.h, e.y);
        if (Math.hypot(s.x - cxp, s.y - cyp) > s.radius + 1) continue;
        s.hitIds.push(e.id);
        if (!s.hitAny) {
          e.ivx += s.dirX * 360;
          if (e.flying) e.ivy -= 120;
        }
        s.hitAny = true;
        damageEnemy(state, e, s.damage, cxp, cyp);
      }

      // d) chefe: cada projétil fere uma vez (até o chefe ficar invulnerável/derrotado)
      const boss = state.boss;
      if (boss && !s.hitBoss && boss.invuln <= 0) {
        if (Math.hypot(s.x - boss.x, s.y - boss.y) <= s.radius + boss.radius) {
          s.hitBoss = true;
          s.hitAny = true;
          damageBoss(state, s.damage, s.x, s.y);
          if (state.status !== 'playing') return;
        }
      }

      // e) projéteis inimigos: apaga sem parar
      for (const bl of state.bullets) {
        if (bl.friendly || bl.life <= 0) continue;
        if (Math.hypot(s.x - bl.x, s.y - bl.y) > s.radius + bl.radius) continue;
        bl.life = 0;
        s.hitAny = true;
        if (bl.cls) state.events.push({ type: 'hit', x: bl.x, y: bl.y, cls: bl.cls });
      }

      // f) orbes de vibrato do Vocal
      for (const h of state.bossHazards) {
        if (h.kind !== 'orb' || !h.live || h.life <= 0) continue;
        if (Math.hypot(s.x - h.x, s.y - h.y) > s.radius + h.hw) continue;
        h.life = 0;
        s.hitAny = true;
        state.events.push({ type: 'hit', x: h.x, y: h.y, cls: h.cls });
      }
    }
    if (burst) {
      state.events.push({
        type: 'blastBurst',
        x: bx,
        y: by,
        angle: Math.atan2(s.vy, s.vx),
        radius: P_BLAST_BURST_RADIUS,
        hit: s.hitAny,
      });
    } else {
      alive.push(s);
    }
  }
  state.blastShots = alive;
}

function updateShocks(state: PlatformState, dt: number): void {
  const p = state.player;
  for (const s of state.shocks) {
    s.life -= dt;
    s.r = Math.min(s.maxR, s.r + s.speed * dt);
    if (!s.hit && p.invuln <= 0 && Math.abs(p.y - s.y) < 46) {
      if (Math.abs(p.x - s.x) <= s.r + 4) {
        s.hit = true;
        damagePlayer(state, s.damage, s.x);
        if (state.status === 'dead') return;
      }
    }
  }
  state.shocks = state.shocks.filter((s) => s.life > 0);
}

function damagePlayer(state: PlatformState, amount: number, fromX: number, knock = true): void {
  const p = state.player;
  // modo teste/laboratório: o jogador observa as classes sem tomar dano
  if (state.sandbox) return;
  if (p.invuln > 0 || state.status !== 'playing') return;
  p.hp -= amount;
  p.invuln = P_HIT_INVULN;
  p.hitFlash = 0.3;
  state.stats.damageTaken += amount;
  if (knock) {
    const dir = p.x >= fromX ? 1 : -1;
    p.vx = dir * 250;
    p.vy = -300;
    p.onGround = false;
    p.dashT = 0;
    p.gliding = false;
  }
  state.events.push({ type: 'hurt', x: p.x, y: p.y - P_PLAYER_H / 2, amount });
  if (p.hp <= 0) {
    p.hp = 0;
    state.status = 'dead';
  }
}

function decay(state: PlatformState, dt: number): void {
  if (state.comboTimer > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) {
      state.comboTimer = 0;
      state.combo = 0;
    }
  }
  const counts = emptyCounts();
  state.enemies = state.enemies.filter((e) => {
    if (e.hp > 0) {
      counts[e.cls]++;
      return true;
    }
    return false;
  });
  state.classCounts = counts;
}

// ============================================================================
//  MODO BOSS — "A MÚSICA": um único chefe; as fases são as seções da faixa e
//  cada instrumento (classe) ataca nas batidas do próprio canal.
// ============================================================================

/**
 * Ajustes do chefe.
 *
 * FILOSOFIA (v5): o chefe não atira sem parar — ele "toca" um instrumento por vez,
 * como um chefe de Cuphead, sempre EM CIMA de uma batida real do próprio canal:
 *  - BATIDA DO CANAL: cada golpe é marcado para uma das próximas batidas (onset) do
 *    canal, entre minLead e maxLead segundos à frente, e só se o canal estiver
 *    tocando naquela batida (canal calado não ataca).
 *  - AVISO: o telegrafo (hazard com delay = lead) aparece na hora e conta até a
 *    batida; a fila entre instrumentos mistura espera, intensidade e acento.
 *  - GOLPE: dispara quando o delay zera (a batida toca), com força
 *    `power = weightIntensity * intensidade + weightAccent * acento`.
 *  - RESPIRO: depois de atacar, o instrumento pula 1 batida própria (golpe forte)
 *    ou 2 (fraco) — o ritmo sai do canal, não de um cooldown fixo.
 *  - FRASE: a cada 3–6 golpes (conforme a seção) o chefe respira por 2–4 tempos da música.
 *  - UM POR VEZ: enquanto um golpe acontece (aviso + efeito + recuperação curta) o
 *    chefe não começa outro; assim a música densa não vira enxurrada de projéteis.
 * O corpo continua dirigido pela energia (RMS) da faixa — isso é só movimento.
 */
export const BOSS_TUNING = {
  hpPerSecond: 14,
  hpMin: 700,
  hpMax: 2800,
  radius: 54,
  y: 505,
  contactDamage: 12,
  contactCd: 0.7,
  phaseInvuln: 0.9,
  /** Peso da intensidade do canal x força do acento no "power" do golpe (0..1). */
  weightIntensity: 0.65,
  weightAccent: 0.35,
  // (movimento do corpo: ver BOSS_MOTION em bossMotion.ts — IA guiada por envelopes do RMS)
  // --- ritmo dos golpes (v5): o chefe ataca NAS BATIDAS reais de cada canal ---
  /** Aviso mínimo antes da batida (s): tempo de ler o telegrafo e se preparar. */
  minLead: 0.4,
  /** O chefe só marca golpe para batidas do canal dentro deste horizonte (s). */
  maxLead: 1.1,
  /** Força (0..1) a partir da qual o instrumento só pula 1 batida própria depois de atacar; abaixo, pula 2. */
  strongPower: 0.55,
  /** Fila de escolha entre instrumentos prontos: peso da intensidade do canal (o resto é o tempo de espera). */
  queueIntensity: 0.45,
  /** Acento da batida na fila de escolha: piso + mistura * acento. */
  queueAccentFloor: 0.7,
  queueAccentMix: 0.6,
  /** Teto do tempo de espera (s) que entra na fila. */
  queueWaitCap: 4,
  /**
   * Frases: depois de `moves` golpes o chefe respira por `rest` tempos da música. É o que
   * separa "a música toca o chefe" de "o chefe ataca sempre que dá".
   */
  phrase: {
    respiro: { moves: 3, rest: 4 },
    pulso: { moves: 4, rest: 3 },
    ataque: { moves: 5, rest: 2 },
    climax: { moves: 6, rest: 2 },
  } as Record<SectionLabel, { moves: number; rest: number }>,
  /** Nas fases intensas, a cada N golpes fortes o Basser e o Guiter tocam a versão dupla. */
  variantEvery: 3,
  /** Duração dos orbes de vibrato do Vocal (s). */
  orbLife: 4.5,
  /** Orbes de vibrato vivos ao mesmo tempo (o Vocal espera se o céu estiver cheio). */
  orbCap: 5,
  /** Teto de avisos/golpes vivos ao mesmo tempo (proteção). */
  hazardCap: 24,
};

/** Instrumento -> tipo do golpe que ele toca no modo boss. */
export const BOSS_MOVE_KIND: Record<ChannelId, BossHazardKind> = {
  drummer: 'shock',
  basser: 'column',
  guiter: 'lane',
  synth: 'chord',
  vox: 'orb',
  piano: 'key',
};

/** Força do golpe (0..1): mistura contínua do volume do canal com o acento da batida. */
export function bossPower(amp: number, accent: number): number {
  return clamp(BOSS_TUNING.weightIntensity * amp + BOSS_TUNING.weightAccent * accent, 0, 1);
}

function makeBossWorld(timeline: Timeline, seed: number): WorldDef {
  const W = 1280; // exatamente uma tela (VIEW_W): câmera fixa
  const mix: Record<ChannelId, number> = { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.1, piano: 0.1 };
  const room: RoomDef = {
    index: 0,
    start: 0,
    end: timeline.duration,
    label: 'ataque',
    energy: 0.75,
    mix,
    width: W,
    solids: [{ x: 0, y: GROUND_Y, w: W, h: ROOM_H - GROUND_Y }],
    platforms: [
      { x: 120, y: 470, w: 250, h: 14 },
      { x: 910, y: 470, w: 250, h: 14 },
    ],
    gaps: [],
    relic: null,
    relicPos: null,
    gate: null,
    spawns: [],
    hue: 278,
  };
  return { rooms: [room], seed };
}

/** Cria a luta contra o chefe "A Música" (arena única; a música inteira é o relógio). */
export function createBossGame(timeline: Timeline, opts: PlatformOptions = {}): PlatformState {
  const state = createPlatformGame(timeline, opts);
  const seed = opts.seed ?? 0x5eed;
  state.world = makeBossWorld(timeline, seed);
  state.roomIndex = 0;
  state.visited = [true];
  state.stats.roomsVisited = 1;
  state.enemies = [];
  state.classCounts = emptyCounts();
  state.nextSpawnIn = Infinity;
  state.bossHazards = [];
  // no duelo contra o chefe o jogador tem todo o kit de movimento
  state.abilities = { dash: true, doubleJump: true, glide: true };
  const p = state.player;
  p.x = 220;
  p.y = GROUND_Y;
  p.safeX = 220;
  p.safeY = GROUND_Y;
  p.airJumps = 1;
  const hpMax = clamp(Math.round(timeline.duration * BOSS_TUNING.hpPerSecond), BOSS_TUNING.hpMin, BOSS_TUNING.hpMax);
  const motion = createBossMotion(760, BOSS_TUNING.y);
  primeBossMotion(motion, clamp(frameAt(timeline, 0).energy, 0, 1));
  state.boss = {
    x: 760,
    y: BOSS_TUNING.y,
    hp: hpMax,
    maxHp: hpMax,
    radius: BOSS_TUNING.radius,
    age: 0,
    flash: 0,
    invuln: 0,
    contactCd: 0,
    phaseKey: '',
    phaseIndex: 0,
    lastAttack: { drummer: -99, basser: -99, guiter: -99, synth: -99, vox: -99, piano: -99 },
    nextBeatAt: emptyCounts(),
    moveCount: emptyCounts(),
    phraseLeft: 0,
    rest: 0,
    act: null,
    motion,
  };
  return state;
}

function bossHazard(
  kind: BossHazardKind,
  cls: ChannelId,
  x: number,
  y: number,
  hw: number,
  hh: number,
  delay: number,
  damage: number,
  power: number,
  extra: Partial<PBossHazard> = {},
): PBossHazard {
  return {
    kind,
    cls,
    x,
    y,
    hw,
    hh,
    vx: 0,
    vy: 0,
    speed: 0,
    delay,
    delay0: Math.max(1e-3, delay),
    life: 0,
    life0: 0,
    damage,
    power,
    hit: false,
    live: false,
    done: false,
    ...extra,
  };
}

/** Orbes de vibrato do Vocal ainda vivos (inclusive os já avisados). */
function liveOrbCount(state: PlatformState): number {
  let n = 0;
  for (const h of state.bossHazards) if (h.kind === 'orb' && h.life > 0) n++;
  return n;
}

/**
 * Marca o golpe de um instrumento: cria os AVISOS (hazards com `delay` até a batida)
 * e o `act` do chefe. O golpe em si dispara sozinho quando o delay de cada hazard
 * zera (na batida do canal). `amp` = intensidade do canal na batida; `lead` = segundos
 * até a batida (aviso). Golpes em sequência (acorde, teclas, orbes) seguem as notas
 * seguintes do próprio instrumento ou, se ele tocou uma só, todas juntas (noteRun).
 */
function beginBossMove(state: PlatformState, b: PBoss, c: ChannelId, beat: Beat, lead: number, amp: number): void {
  const room = currentRoom(state);
  const W = room.width;
  const p = state.player;
  const power = bossPower(amp, beat.strength);
  const label = sectionAt(state.timeline, beat.t).label;
  const count = b.moveCount[c]++;
  const double =
    (label === 'ataque' || label === 'climax') &&
    power >= BOSS_TUNING.strongPower &&
    count % BOSS_TUNING.variantEvery === BOSS_TUNING.variantEvery - 1;
  let tail = 0.14; // ocupação depois da batida (golpe + recuperação curta)
  const push = (h: PBossHazard) => {
    if (state.bossHazards.length < BOSS_TUNING.hazardCap) state.bossHazards.push(h);
  };

  switch (c) {
    case 'drummer': {
      // Batida no chão: anel de choque no lugar onde você está (pule ou saia da área)
      const maxR = 150 + 190 * power;
      const speed = 420 + 160 * power;
      push(
        bossHazard('shock', c, clamp(p.x, 60, W - 60), GROUND_Y, maxR, 0, lead, Math.round(7 + 7 * power), power, {
          speed,
        }),
      );
      tail = 0.14;
      break;
    }
    case 'basser': {
      // Coluna de grave: trava no seu X e desce do céu até o chão (saia para o lado)
      const hw = 34 + 46 * power;
      const x0 = clamp(p.x, 40, W - 40);
      const xs = [x0];
      // versão dupla: a segunda coluna fecha o lado do centro e deixa um vão entre as duas
      if (double) xs.push(x0 + (x0 < W / 2 ? 1 : -1) * (hw * 2 + 110));
      for (const x of xs) {
        push(
          bossHazard('column', c, x, GROUND_Y, hw, GROUND_Y, lead, Math.round(9 + 7 * power), power, { life: 0.24, life0: 0.24 }),
        );
      }
      tail = 0.14;
      break;
    }
    case 'guiter': {
      // Corte horizontal na sua altura: faixa atravessando a arena (suba ou desça da faixa)
      const laneY = clamp(p.y - P_PLAYER_H / 2, 110, GROUND_Y - 40);
      const hh = 10 + 16 * power;
      const ys = [laneY];
      // versão dupla: outra corda 150 px acima (ou abaixo); entre as duas cabe o jogador
      if (double) ys.push(laneY - 150 > 110 ? laneY - 150 : laneY + 150);
      for (const y of ys) {
        push(bossHazard('lane', c, W / 2, y, W / 2, hh, lead, Math.round(8 + 6 * power), power, { life: 0.16, life0: 0.16 }));
      }
      tail = 0.14;
      break;
    }
    case 'synth': {
      // Acorde em arpejo: 2..4 colunas em 7 faixas; a sua faixa é a primeira, as outras abrem em leque
      const n = 2 + Math.round(2 * power);
      const colW = W / 7;
      const pc = clamp(Math.floor(p.x / colW), 0, 6);
      const offs = [0, 2, -2, 3, -3, 1];
      const hw = 42 + 14 * power;
      const at = noteRun(state.timeline, c, beat, n);
      for (let k = 0; k < n; k++) {
        const col = (((pc + offs[k]!) % 7) + 7) % 7;
        const x = (col + 0.5) * colW;
        push(
          bossHazard('chord', c, x, GROUND_Y, hw, GROUND_Y, lead + at[k]!, Math.round(7 + 6 * power), power, {
            life: 0.18,
            life0: 0.18,
          }),
        );
      }
      tail = at[n - 1]! + 0.16;
      break;
    }
    case 'piano': {
      // Teclas caindo em cascata: 3..6 teclas com vãos, alternando aos lados de você. Cada
      // tecla ATERRISSA na nota: a queda é a parte final do aviso
      const n = 3 + Math.round(3 * power);
      const step = 104 + 26 * power;
      const hw = 21 + 3 * power;
      const hh = 18;
      const fallT = clamp(lead * 0.6, 0.24, 0.45);
      const fall = (GROUND_Y + 6) / fallT; // de -hh-6 até encostar a base no chão
      const at = noteRun(state.timeline, c, beat, n);
      const span = W - 72;
      const offs = [0, 1, -1, 2, -2, 3];
      for (let k = 0; k < n; k++) {
        let x = p.x + offs[k]! * step;
        x = 36 + ((((x - 36) % span) + span) % span); // teclado cíclico: dá a volta na arena
        push(
          bossHazard('key', c, x, -hh - 6, hw, hh, lead + at[k]! - fallT, Math.round(7 + 6 * power), power, {
            speed: fall,
            life: 0.16,
            life0: 0.16,
          }),
        );
      }
      tail = at[n - 1]! + 0.16;
      break;
    }
    case 'vox': {
      // Orbes de vibrato: 1..3 vozes que te perseguem devagar (corte com a espada, corra ou use a investida);
      // respeitam o teto de orbes vivos para o céu não lotar num trecho só de voz
      const n = Math.max(1, Math.min(1 + Math.round(2 * power), BOSS_TUNING.orbCap - liveOrbCount(state)));
      const speed = 85 + 65 * power;
      const at = noteRun(state.timeline, c, beat, n);
      for (let k = 0; k < n; k++) {
        push(
          bossHazard('orb', c, (k - (n - 1) / 2) * 40, b.y, 12, 12, lead + at[k]!, Math.round(9 + 5 * power), power, {
            speed: speed * (1 + 0.12 * k), // vozes em ritmos diferentes não viram uma bola só
            life: BOSS_TUNING.orbLife,
            life0: BOSS_TUNING.orbLife,
          }),
        );
      }
      tail = at[n - 1]! + 0.16;
      break;
    }
  }
  b.act = { cls: c, kind: BOSS_MOVE_KIND[c], power, windup: lead, windup0: lead, busy: lead + tail, struck: false };
}

function rectHitsPlayer(p: PPlayer, x0: number, y0: number, x1: number, y1: number): boolean {
  return x1 >= p.x - P_PLAYER_W / 2 && x0 <= p.x + P_PLAYER_W / 2 && y1 >= p.y - P_PLAYER_H && y0 <= p.y;
}

/**
 * Avisos e golpes do chefe. Cada hazard conta o `delay` (aviso) e, ao zerar, dispara
 * na batida do canal: anel de choque, coluna, faixa, tecla que cai ou orbe que persegue.
 */
function updateBossHazards(state: PlatformState, dt: number): void {
  if (state.bossHazards.length === 0) return;
  const b = state.boss;
  if (!b) return;
  const p = state.player;
  const room = currentRoom(state);
  const keep: PBossHazard[] = [];
  for (const h of state.bossHazards) {
    if (!h.live) {
      // ---- aviso (telegrafo) ----
      h.delay -= dt;
      if (h.delay > 1e-9) {
        keep.push(h);
        continue;
      }
      h.live = true;
      if (h.kind === 'shock') {
        // vira a onda de choque viva (state.shocks cuida da expansão e da colisão)
        const life = Math.max(0.2, (h.hw - 16) / Math.max(1, h.speed));
        state.shocks.push({
          x: h.x,
          y: GROUND_Y,
          r: 16,
          maxR: h.hw,
          speed: h.speed,
          life,
          maxLife: life,
          damage: h.damage,
          color: ENEMIES.drummer.color,
          hit: false,
          cls: 'drummer',
        });
        state.events.push({ type: 'slam', x: h.x, y: GROUND_Y, radius: h.hw, cls: 'drummer' });
        continue;
      }
      if (h.kind === 'column' || h.kind === 'chord') {
        h.life = h.life0;
        if (Math.abs(p.x - h.x) <= h.hw + P_PLAYER_W / 2) {
          h.hit = true;
          damagePlayer(state, h.damage, h.x);
        }
        state.events.push({ type: 'bossStrike', x: h.x, y: h.y, cls: h.cls, kind: h.kind });
        if (state.status !== 'playing') return;
      } else if (h.kind === 'lane') {
        h.life = h.life0;
        state.events.push({ type: 'bossStrike', x: h.x, y: h.y, cls: h.cls, kind: h.kind });
      } else if (h.kind === 'key') {
        h.y = -h.hh - 6;
        state.events.push({ type: 'bossStrike', x: h.x, y: GROUND_Y, cls: h.cls, kind: h.kind });
      } else {
        // orbe: nasce na "boca" do chefe, do lado do jogador
        const side = p.x >= b.x ? 1 : -1;
        h.y = b.y + 6 + h.x; // durante o aviso, x guarda a posição da voz no acorde
        h.x = b.x + side * b.radius * 0.8;
        h.life = h.life0;
        state.events.push({ type: 'bossStrike', x: h.x, y: h.y, cls: h.cls, kind: h.kind });
      }
      keep.push(h);
      continue;
    }

    // ---- golpe já disparado ----
    if (h.kind === 'column' || h.kind === 'chord') {
      h.life -= dt;
      if (h.life > 0) keep.push(h);
      continue;
    }
    if (h.kind === 'lane') {
      h.life -= dt;
      if (!h.hit && p.invuln <= 0) {
        const top = h.y - h.hh;
        const bot = h.y + h.hh;
        if (p.y - P_PLAYER_H <= bot && p.y >= top) {
          h.hit = true;
          // faixa atravessa a arena: empurra para o centro
          damagePlayer(state, h.damage, p.x < room.width / 2 ? p.x - 1 : p.x + 1);
          if (state.status !== 'playing') return;
        }
      }
      if (h.life > 0) keep.push(h);
      continue;
    }
    if (h.kind === 'key') {
      if (!h.done) {
        h.y += h.speed * dt;
        if (!h.hit && p.invuln <= 0 && rectHitsPlayer(p, h.x - h.hw, h.y - h.hh, h.x + h.hw, h.y + h.hh)) {
          h.hit = true;
          damagePlayer(state, h.damage, h.x);
          if (state.status !== 'playing') return;
        }
        if (h.y + h.hh >= GROUND_Y) {
          h.y = GROUND_Y - h.hh;
          h.done = true;
          h.life = h.life0;
          if (!h.hit && p.invuln <= 0 && p.onGround && Math.abs(p.x - h.x) <= h.hw + P_PLAYER_W / 2) {
            h.hit = true;
            damagePlayer(state, h.damage, h.x);
            if (state.status !== 'playing') return;
          }
          state.events.push({ type: 'slam', x: h.x, y: GROUND_Y, radius: 46, cls: 'piano' });
        }
      } else {
        h.life -= dt;
        if (h.life <= 0) continue;
      }
      keep.push(h);
      continue;
    }
    // orb: persegue o jogador devagar; some ao encostar, ao expirar ou quando a espada corta (life = 0)
    h.life -= dt;
    if (h.life <= 0) continue;
    const dx = p.x - h.x;
    const dy = p.y - P_PLAYER_H / 2 - h.y;
    const len = Math.hypot(dx, dy) || 1;
    h.vx = (dx / len) * h.speed;
    h.vy = (dy / len) * h.speed;
    h.x += h.vx * dt;
    h.y += h.vy * dt;
    if (!h.hit && p.invuln <= 0) {
      const nx = clamp(h.x, p.x - P_PLAYER_W / 2, p.x + P_PLAYER_W / 2);
      const ny = clamp(h.y, p.y - P_PLAYER_H, p.y);
      const ddx = h.x - nx;
      const ddy = h.y - ny;
      if (ddx * ddx + ddy * ddy <= h.hw * h.hw) {
        h.hit = true;
        damagePlayer(state, h.damage, h.x);
        if (state.status !== 'playing') return;
        continue; // some ao acertar
      }
    }
    keep.push(h);
  }
  state.bossHazards = keep;
}

function damageBoss(state: PlatformState, amount: number, hx: number, hy: number): void {
  const b = state.boss;
  if (!b || b.invuln > 0 || state.status !== 'playing') return;
  b.hp = Math.max(0, b.hp - amount);
  b.flash = 0.14;
  state.stats.score += amount;
  state.events.push({ type: 'bossHit', x: hx, y: hy, damage: amount });
  if (b.hp <= 0) {
    state.status = 'won';
    state.stats.kills++;
    state.stats.score += 1000;
    state.bullets = [];
    state.pending = [];
    state.blastShots = [];
    state.shocks = [];
    state.bossHazards = [];
    b.act = null;
    state.events.push({ type: 'bossDown', x: b.x, y: b.y });
    state.events.push({ type: 'win' });
  }
}

function updateBoss(state: PlatformState, dt: number, frame: Frame, musicTime: number, prevTime: number): void {
  const b = state.boss;
  if (!b) return;
  const room = currentRoom(state);
  const p = state.player;
  b.age += dt;
  b.flash = Math.max(0, b.flash - dt);
  b.invuln = Math.max(0, b.invuln - dt);
  b.contactCd = Math.max(0, b.contactCd - dt);

  // FASE = seção da música tocando agora (o chefe É a música)
  const sec = sectionAt(state.timeline, musicTime);
  const secIdx = Math.max(0, state.timeline.sections.indexOf(sec));
  const key = `${secIdx}:${sec.label}`;
  if (b.phaseKey !== key) {
    const first = b.phaseKey === '';
    b.phaseKey = key;
    b.phaseIndex = secIdx;
    if (!first && state.status === 'playing') {
      // transição de fase estilo Cuphead: fica invulnerável, limpa avisos/golpes/tiros e "ruge"
      b.invuln = BOSS_TUNING.phaseInvuln;
      b.act = null;
      b.phraseLeft = 0;
      b.rest = 0;
      // a rajada que estava no ar some com a limpeza: devolve a carga em vez de gastar à toa
      if (state.blastShots.some((s) => !s.hitBoss)) p.charge = 1;
      state.bossHazards = [];
      state.bullets = [];
      state.pending = [];
      state.blastShots = [];
      state.shocks = [];
      state.events.push({ type: 'slam', x: b.x, y: b.y, radius: 150, cls: 'drummer' });
    }
  }

  // movimento dirigido pela IA que analisa o RMS: envelopes rápido (ataques/crescendos)
  // e lento (tendência) escolhem entre deriva (calmo), arcos (médio), figura-8 (energia
  // sustentada), investida (crescendo) e mergulho no jogador (pico forte, com aviso no
  // chão). O corpo continua sendo perigo de contato; quem dispara ataques é o agendador
  // de batidas (não o movimento).
  const e = clamp(frame.energy, 0, 1);
  stepBossMotion(b.motion, dt, { energy: e, playerX: p.x, width: room.width });
  b.x = b.motion.x;
  b.y = b.motion.y;

  // a música voltou ao início (loop): a fila de batidas puladas recomeça
  if (musicTime < prevTime - 1e-6) {
    for (const c of CHANNEL_IDS) {
      b.nextBeatAt[c] = 0;
      b.lastAttack[c] = Math.min(b.lastAttack[c], musicTime) - state.timeline.duration;
    }
  }

  // transição de fase: o chefe "carrega" (não ataca); os golpes/avisos já foram limpos
  if (b.invuln > 0) return;

  // 1) avisos e golpes já marcados (contam o delay e disparam na batida do canal)
  updateBossHazards(state, dt);
  if (state.status !== 'playing') return;

  // 2) golpe em andamento: windup até a batida + recuperação curta
  if (b.act) {
    const act = b.act;
    act.windup = Math.max(0, act.windup - dt);
    if (!act.struck && act.windup <= 1e-9) act.struck = true;
    act.busy -= dt;
    if (act.busy <= 0) {
      b.act = null;
      if (--b.phraseLeft <= 0) b.rest = BOSS_TUNING.phrase[sec.label].rest * beatPeriod(state.timeline);
    }
  } else if (b.rest > 0) {
    b.rest = Math.max(0, b.rest - dt);
  }

  // 3) Livre: marca o próximo golpe NA PRÓXIMA BATIDA de um dos instrumentos. O ritmo
  //    sai das batidas REAIS de cada canal (nada de carga): o chefe olha as batidas
  //    à frente (minLead..maxLead), cada instrumento só usa as batidas do PRÓPRIO
  //    canal, pula 1 batida sua depois de um golpe forte (2 depois de um fraco) e a
  //    fila entre os prontos mistura espera, intensidade atual e acento da batida.
  //    O aviso é desenhado já; o golpe dispara quando a batida toca. Um por vez:
  //    depois da batida o chefe ainda fica ocupado `tail` segundos.
  if (!b.act) {
    const rhythm = rhythmFor(state, prevTime, musicTime);
    // o respiro acaba na batida, não no aviso: o próximo golpe já pode ser avisado dentro dele
    const minLead = Math.max(BOSS_TUNING.minLead, b.rest);
    let pick: {
      c: ChannelId;
      beat: Beat;
      lead: number;
      amp: number;
      power: number;
      score: number;
    } | null = null;
    for (const c of CHANNEL_IDS) {
      if (c === 'vox' && liveOrbCount(state) >= BOSS_TUNING.orbCap) continue;
      for (const u of rhythm.upcoming[c]!) {
        if (u.in < minLead - 1e-6) continue;
        if (u.in > BOSS_TUNING.maxLead) break;
        if (u.beat.t < b.nextBeatAt[c]! - 1e-6) continue; // batidas que o instrumento pula depois de atacar
        // o canal precisa estar TOCANDO na batida (canal calado não ataca, mesmo com um
        // transiente solto); volume do canal NO MOMENTO DA BATIDA + força do acento
        const beatFrame = frameAt(state.timeline, u.beat.t);
        if (!beatFrame.active[c]) continue;
        const amp = clamp(beatFrame.intensity[c], 0, 1);
        const power = bossPower(amp, u.beat.strength);
        const last = b.lastAttack[c]!;
        const wait = musicTime - last;
        const score =
          (0.2 + Math.min(BOSS_TUNING.queueWaitCap, Math.max(0, wait))) *
          (BOSS_TUNING.queueIntensity + (1 - BOSS_TUNING.queueIntensity) * amp) *
          (BOSS_TUNING.queueAccentFloor + BOSS_TUNING.queueAccentMix * u.beat.strength);
        if (!pick || score > pick.score) pick = { c, beat: u.beat, lead: u.in, amp, power, score };
        break; // a próxima batida elegível do canal já é a melhor dele
      }
    }
    if (pick) {
      const c = pick.c;
      if (b.phraseLeft <= 0) b.phraseLeft = BOSS_TUNING.phrase[sec.label].moves;
      b.rest = 0;
      beginBossMove(state, b, c, pick.beat, pick.lead, pick.amp);
      const skip = pick.power >= BOSS_TUNING.strongPower ? 1 : 2;
      const list = beatsOf(state.timeline, c);
      const idx = firstAfter(list, pick.beat.t + 1e-6) - 1;
      b.lastAttack[c] = pick.beat.t;
      b.nextBeatAt[c] = list[idx + skip + 1]?.t ?? Infinity;
    }
  }

  // 5) dano de contato com o corpo do chefe (quem quica por cima não se fere)
  const bouncingOffTop = p.vy < 0 && p.y <= b.y - b.radius * 0.25;
  if (b.contactCd <= 0 && p.invuln <= 0 && !bouncingOffTop) {
    const nx = clamp(b.x, p.x - P_PLAYER_W / 2, p.x + P_PLAYER_W / 2);
    const ny = clamp(b.y, p.y - P_PLAYER_H, p.y);
    const dx = b.x - nx;
    const dy = b.y - ny;
    if (dx * dx + dy * dy <= b.radius * b.radius * 0.72) {
      b.contactCd = BOSS_TUNING.contactCd;
      damagePlayer(state, BOSS_TUNING.contactDamage, b.x);
    }
  }
}

/** Snapshot puro para testes de determinismo. */
export function snapshotPlatform(state: PlatformState): string {
  return JSON.stringify({
    time: Math.round(state.time * 1e6) / 1e6,
    status: state.status,
    room: state.roomIndex,
    p: [state.player.x, state.player.y, state.player.hp],
    abilities: state.abilities,
    visited: state.visited,
    enemies: state.enemies.map((e) => [e.id, e.cls, e.x, e.y, e.hp, e.act, e.move, e.beatSeq]),
    bullets: state.bullets.map((b) => [b.x, b.y, b.friendly, b.life, b.kind]),
    blastShots: state.blastShots.map((b) => [Math.round(b.x), Math.round(b.y)]),
    shocks: state.shocks.map((s) => [s.x, s.y, s.r, s.hit]),
    boss: state.boss ? [Math.round(state.boss.hp), Math.round(state.boss.x), Math.round(state.boss.y), state.boss.phaseIndex] : null,
    stats: state.stats,
    combo: state.combo,
  });
}

export { ABILITIES, ENEMY_ORDER, SHRINE_Y };
export type { AbilityId };
export type { InputState };
