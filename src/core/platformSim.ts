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
import { MOVESET, MOVE_LEAD, type EnemyMove, type PathTuning } from './movesetConfig';
import { createRng, pickWeighted, randRange } from './rng';
import { CHANNEL_IDS, type ChannelId, type Frame, type InputState, type SectionLabel, type Timeline } from './types';

export type { EnemyMove } from './movesetConfig';

// ---------- físico do jogador ----------
export const P_GRAVITY = 2100;
export const P_JUMP_V = 720;
export const P_MOVE_SPEED = 300;
export const P_ACCEL_GROUND = 3600;
export const P_ACCEL_AIR = 2400;
export const P_MAX_FALL = 900;
export const P_COYOTE = 0.1;
export const P_JUMP_BUFFER = 0.12;

export const P_DASH_SPEED = 820;
export const P_DASH_TIME = 0.16;
export const P_DASH_CD = 0.9;
export const P_DASH_INVULN = 0.24;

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
  down: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;
  dashPressed: boolean;
  shoot: boolean;
  aimX: number;
  aimY: number;
}

export const EMPTY_PLATFORM_INPUT: PlatformInput = {
  left: false,
  right: false,
  down: false,
  jumpPressed: false,
  jumpHeld: false,
  dashPressed: false,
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
  dashCd: number;
  dashDir: number;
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

export type PlatformEvent =
  | { type: 'shoot'; x: number; y: number; angle: number }
  | { type: 'sword'; x: number; y: number; angle: number; hit: boolean }
  | { type: 'bossHit'; x: number; y: number; damage: number }
  | { type: 'bossDown'; x: number; y: number }
  | { type: 'hit'; x: number; y: number; cls: ChannelId }
  | { type: 'kill'; x: number; y: number; cls: ChannelId; gain: number }
  | { type: 'spawn'; x: number; y: number; cls: ChannelId }
  | { type: 'enemyShoot'; x: number; y: number; cls: ChannelId }
  | { type: 'slam'; x: number; y: number; radius: number; cls: ChannelId }
  | { type: 'takeoff'; x: number; y: number; cls: ChannelId }
  | { type: 'rush'; x: number; y: number; cls: ChannelId }
  | { type: 'slash'; x: number; y: number; dir: number; finisher: boolean; cls: ChannelId }
  | { type: 'hurt'; x: number; y: number; amount: number }
  | { type: 'dash'; x: number; y: number }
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
}

export interface PlatformState {
  world: WorldDef;
  timeline: Timeline;
  roomIndex: number;
  /** Presente só no modo boss: o chefe que é a música. */
  boss?: PBoss;
  /** Tempo de jogo (segundos reais desde o início da run). */
  time: number;
  status: PlatformStatus;
  player: PPlayer;
  abilities: Record<AbilityId, boolean>;
  enemies: PEnemy[];
  bullets: PBullet[];
  /** Tiros escalonados aguardando o atraso (arpejo do Piano). */
  pending: PPendingShot[];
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
      dashCd: 0,
      dashDir: 1,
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
    shocks: [],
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

export interface Beat {
  /** Tempo absoluto na música (s). */
  t: number;
  /** Força do onset (0..1). */
  strength: number;
}

const BEAT_CACHE = new WeakMap<Timeline, Record<ChannelId, Beat[]>>();

/** Picos de onset de cada canal (a análise já entrega um pulso de 1 frame por pico). */
export function beatsOf(timeline: Timeline, c: ChannelId): Beat[] {
  let cache = BEAT_CACHE.get(timeline);
  if (!cache) {
    cache = { drummer: [], basser: [], guiter: [], synth: [], vox: [], piano: [] };
    const frames = timeline.frames;
    const fps = timeline.fps;
    for (const ch of CHANNEL_IDS) {
      const arr: Beat[] = [];
      for (let i = 0; i < frames.length; i++) {
        const v = frames[i]!.onset[ch];
        if (v > 0.24) arr.push({ t: i / fps, strength: v });
      }
      cache[ch] = arr;
    }
    BEAT_CACHE.set(timeline, cache);
  }
  return cache[c];
}

export interface UpcomingBeat {
  beat: Beat;
  /** Quanto falta (s) a partir de agora, já considerando a volta do loop. */
  in: number;
}

interface RhythmStep {
  /** Batidas que tocaram neste passo, por canal. */
  fresh: Record<ChannelId, Beat[]>;
  /** Próximas batidas do trecho em ordem (inclui o loop seguinte), até ~4 s à frente. */
  upcoming: Record<ChannelId, UpcomingBeat[]>;
}

const BEAT_LOOKAHEAD = 4;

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

function rhythmFor(state: PlatformState, prev: number, now: number): RhythmStep {
  // A música INTEIRA é o relógio do mundo: as batidas vêm do ponto em que a faixa
  // está tocando agora, não do trecho temático da sala.
  const s = 0;
  const e = state.timeline.duration;
  const fresh: Record<ChannelId, Beat[]> = { drummer: [], basser: [], guiter: [], synth: [], vox: [], piano: [] };
  const upcoming: Record<ChannelId, UpcomingBeat[]> = {
    drummer: [],
    basser: [],
    guiter: [],
    synth: [],
    vox: [],
    piano: [],
  };
  const wrap = now < prev - 1e-6;
  for (const c of CHANNEL_IDS) {
    const beats =
      state.sandbox && state.sandboxMetronome && state.sandboxClass === c
        ? labBeatsOf(state.timeline, c)
        : beatsOf(state.timeline, c);
    const inside: Beat[] = [];
    for (const b of beats) {
      if (b.t < s - 1e-6 || b.t >= e - 1e-4) continue;
      inside.push(b);
      const hit = wrap
        ? b.t > prev + 1e-6 || b.t <= now + 1e-6
        : b.t > prev + 1e-6 && b.t <= now + 1e-6;
      if (hit) fresh[c]!.push(b);
    }
    // próximas batidas: resto deste ciclo + começo do próximo (a música toca em loop)
    const list = upcoming[c]!;
    for (const b of inside) {
      const d = b.t - now;
      if (d > 1e-6 && d <= BEAT_LOOKAHEAD) list.push({ beat: b, in: d });
    }
    const loopNow = clamp(now, s, e);
    const cycle = Math.max(0, loopNow - s);
    const loopLen = Math.max(0, e - s);
    const rest = loopLen - cycle;
    for (const b of inside) {
      const d = rest + (b.t - s);
      if (d > BEAT_LOOKAHEAD) break;
      list.push({ beat: b, in: d });
    }
  }
  return { fresh, upcoming };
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
  p.dashCd = Math.max(0, p.dashCd - dt);
  p.shootAnim = Math.max(0, p.shootAnim - dt);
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

  // Investida (sigilo do Drummer)
  if (input.dashPressed && state.abilities.dash && p.dashCd <= 0 && p.dashT <= 0) {
    p.dashT = P_DASH_TIME;
    p.dashCd = P_DASH_CD;
    p.dashDir = dir !== 0 ? dir : p.facing;
    p.invuln = Math.max(p.invuln, P_DASH_INVULN);
    p.vy = 0;
    p.vx = 0;
    p.gliding = false;
    state.events.push({ type: 'dash', x: p.x, y: p.y - 22 });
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

  if (p.dashT > 0) {
    p.dashT = Math.max(0, p.dashT - dt);
    p.vx = p.dashDir * P_DASH_SPEED;
    p.vy = 0;
    if (p.dashT <= 0) p.vx = p.dashDir * P_MOVE_SPEED;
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
    if (p.dashT > 0) p.dashT = 0;
    if (barrier && room.gate && input.right && p.x + P_PLAYER_W / 2 >= barrier.x - 1.5 && state.gateHintCd <= 0) {
      state.gateHintCd = 1.6;
      state.events.push({ type: 'gate', x: barrier.x, y: p.y - 80, ability: room.gate });
    }
    p.vx = 0;
  }

  // eixo Y (pulado durante a investida: ela é horizontal)
  if (p.dashT <= 0) {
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
  }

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
    p.gliding = false;
    if (!state.sandbox) {
      state.events.push({ type: 'pit', x: p.x, y: p.y });
      damagePlayer(state, P_PIT_DAMAGE, p.x, false);
      p.invuln = Math.max(p.invuln, 1.0);
      if (state.status === 'dead') return;
    }
  }

  // golpe de espada (livre, sem relação com o beat): arco na direção da mira
  if (input.shoot && p.fireCd <= 0 && p.dashT <= 0) {
    p.fireCd = P_SWORD_CD;
    p.shootAnim = P_SWORD_ANIM;
    const cx = p.x;
    const cy = p.y - P_PLAYER_H / 2;
    const aimAng = Math.atan2(p.aimY, p.aimX);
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
    state.stats.shotsFired++;
    if (hitAny) state.stats.hits++;
    state.events.push({ type: 'sword', x: cx, y: cy, angle: aimAng, hit: hitAny });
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
  state.shocks = [];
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
      e.airVx = clamp((tx - e.x) * 0.7, -430, 430); // airVx decai ~exp(-0.7t) → pousa em tx
      e.vy = -660;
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
      const T = clamp(dy / 680, 0.2, 0.62);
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
      // ARPEJO EM ESCADA: as notas saem uma a cada 60 ms (não todas de uma vez)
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
          delay: k * 0.06,
        });
      }
      state.events.push({ type: 'enemyShoot', x: cx, y: cy, cls: 'piano' });
      setRecover(e, 0.4);
      break;
    }
  }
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
    e.active = frame.active[e.cls];
    const i = e.intensity;

    const ex = e.x;
    const ey = e.y - e.h / 2;
    const dx = p.x - ex;
    const dy = p.y - P_PLAYER_H / 2 - ey;
    const dir = dx >= 0 ? 1 : -1;
    const ctx: MoveCtx = { state, room, p, dt, t: musicTime, frame };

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
          const upcomingViews = up.map((u) => ({ in: u.in, strength: u.beat.strength }));
          const picked = pickBeatForMove(upcomingViews, e.beatSeq, wanted.move);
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
 * Ajustes do chefe (dano, velocidades, limites).
 * IMPORTANTE: o chefe NÃO tem padrões de ataque inventados nem cooldowns fixos.
 * Cada batida (onset) de um canal ativo dispara o ataque daquele instrumento, e a
 * FORÇA do ataque (quantos projéteis, tamanho, velocidade, dano) vem direto do
 * sinal da música: intensidade do canal (alto/baixo) + força do acento (onset).
 * O movimento e o tamanho do corpo seguem a energia (RMS) da faixa.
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
  /** Teto de projéteis simultâneos (só para não travar em músicas muito densas). */
  bulletCap: 140,
  /** Peso da intensidade do canal x força do acento no "power" do golpe (0..1). */
  weightIntensity: 0.65,
  weightAccent: 0.35,
  /** Quanto a energia da música move/levanta o corpo do chefe (px). */
  energyLift: 70,
};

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
  // no duelo contra o chefe o jogador tem todo o kit de movimento
  state.abilities = { dash: true, doubleJump: true, glide: true };
  const p = state.player;
  p.x = 220;
  p.y = GROUND_Y;
  p.safeX = 220;
  p.safeY = GROUND_Y;
  p.airJumps = 1;
  const hpMax = clamp(Math.round(timeline.duration * BOSS_TUNING.hpPerSecond), BOSS_TUNING.hpMin, BOSS_TUNING.hpMax);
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
  };
  return state;
}

/**
 * Ataque de um instrumento do chefe. Dispara em CADA batida (onset) do canal dele,
 * e a força sai do próprio sinal da música:
 *   amp    = intensidade do canal agora (0..1, o "alto/baixo" do instrumento)
 *   accent = força do acento (onset) desta batida (0..1)
 * `power` = mistura dos dois (BOSS_TUNING.weightIntensity/weightAccent) e escala
 * quantidade de projéteis, tamanho, velocidade e dano de forma contínua:
 * música calma = 1 tiro pequeno e lento; música forte = vários, maiores e rápidos.
 */
function bossAttack(state: PlatformState, b: PBoss, c: ChannelId, amp: number, accent: number): void {
  const room = currentRoom(state);
  const p = state.player;
  const px = p.x;
  const py = p.y - P_PLAYER_H / 2;
  const aim = Math.atan2(py - b.y, px - b.x);
  const power = clamp(BOSS_TUNING.weightIntensity * amp + BOSS_TUNING.weightAccent * accent, 0, 1);
  switch (c) {
    case 'drummer': {
      // ondas rasteiras para os dois lados do corpo; mais forte = mais rápidas/grandes
      const sp = 180 + 170 * power;
      const rad = 12 + 12 * power;
      for (const dirS of [-1, 1]) {
        enemyBullet(state, 'drummer', 'wave', b.x + dirS * 40, GROUND_Y - 12, dirS * sp, 0, rad, 5 + 6 * power, 5.2);
      }
      state.events.push({ type: 'enemyShoot', x: b.x, y: GROUND_Y - 10, cls: 'drummer' });
      break;
    }
    case 'basser': {
      // orbes de grave mirados: 1 (baixo calmo) a 3 (baixo forte)
      const n = 1 + Math.round(amp * 2);
      const spread = 0.12 + 0.16 * amp;
      const sp = 190 + 140 * power;
      for (let k = 0; k < n; k++) {
        const a = aim + (k - (n - 1) / 2) * spread;
        enemyBullet(
          state,
          'basser',
          'bass',
          b.x + Math.cos(a) * 60,
          b.y + Math.sin(a) * 60,
          Math.cos(a) * sp,
          Math.sin(a) * sp,
          7 + 6 * power,
          6 + 6 * power,
          5.2,
        );
      }
      state.events.push({ type: 'enemyShoot', x: b.x, y: b.y, cls: 'basser' });
      break;
    }
    case 'guiter': {
      // crescente na direção do jogador, na altura dele; acento forte = segundo corte espelhado
      const dirS = px >= b.x ? 1 : -1;
      const y = clamp(py, 60, GROUND_Y - 22);
      const sp = 260 + 220 * power;
      const rad = 10 + 8 * power;
      enemyBullet(state, 'guiter', 'slash', b.x + dirS * 56, y, dirS * sp, 0, rad, 6 + 6 * power, 3.2);
      if (power > 0.65) {
        const y2 = clamp(y + (y > GROUND_Y - 130 ? -86 : 86), 50, GROUND_Y - 22);
        enemyBullet(state, 'guiter', 'slash', b.x + dirS * 56, y2, dirS * sp, 0, rad, 5 + 5 * power, 3.2);
      }
      state.events.push({ type: 'slash', x: b.x, y, dir: dirS, finisher: power > 0.65, cls: 'guiter' });
      break;
    }
    case 'synth': {
      // notas miradas: 1 (calmo) a 4 (forte), abrindo em leque conforme a intensidade
      const n = 1 + Math.round(amp * 3);
      const sp = 170 + 130 * power;
      for (let k = 0; k < n; k++) {
        const a = aim + (k - (n - 1) / 2) * (0.16 + 0.12 * amp);
        enemyBullet(
          state,
          'synth',
          'note',
          b.x + Math.cos(a) * 58,
          b.y + Math.sin(a) * 58,
          Math.cos(a) * sp,
          Math.sin(a) * sp,
          4 + 4 * power,
          5 + 4 * power,
          5.0,
        );
      }
      state.events.push({ type: 'enemyShoot', x: b.x, y: b.y, cls: 'synth' });
      break;
    }
    case 'vox': {
      // vibrato: 2 notas (voz baixa) a 5 notas (voz forte) em leque agudo
      const n = 2 + Math.round(amp * 3);
      const spread = 0.2 + 0.16 * amp;
      const sp = 225 + 130 * power;
      for (let k = 0; k < n; k++) {
        const a = aim + (k - (n - 1) / 2) * spread;
        enemyBullet(
          state,
          'vox',
          'vibrato',
          b.x + Math.cos(a) * 58,
          b.y + Math.sin(a) * 58,
          Math.cos(a) * sp,
          Math.sin(a) * sp,
          4 + 3 * power,
          4 + 4 * power,
          3.4,
        );
      }
      state.events.push({ type: 'enemyShoot', x: b.x, y: b.y, cls: 'vox' });
      break;
    }
    case 'piano': {
      // teclas caindo ao redor do jogador: 1 (tecla fraca) a 5 (acorde forte)
      const n = 1 + Math.round(amp * 4);
      const gapX = 54 + 36 * power;
      const vy = 150 + 150 * power;
      for (let k = 0; k < n; k++) {
        const x = clamp(px + (k - (n - 1) / 2) * gapX, 30, room.width - 30);
        enemyBullet(state, 'piano', 'note', x, 46, 0, vy, 5 + 3 * power, 5 + 5 * power, 6.0);
      }
      state.events.push({ type: 'enemyShoot', x: b.x, y: b.y, cls: 'piano' });
      break;
    }
  }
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
    state.shocks = [];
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
      // transição de fase estilo Cuphead: fica invulnerável, limpa os tiros e "ruge"
      b.invuln = BOSS_TUNING.phaseInvuln;
      state.bullets = [];
      state.pending = [];
      state.shocks = [];
      state.events.push({ type: 'slam', x: b.x, y: b.y, radius: 150, cls: 'drummer' });
    }
  }

  // movimento dirigido pela ENERGIA (RMS) da música agora: alto = agitado e mais alto na
  // tela; baixo = lento e mais baixo. O corpo "respira" com o volume da faixa.
  const e = clamp(frame.energy, 0, 1);
  const cx = room.width / 2;
  const rate = 0.35 + 1.15 * e;
  const ampX = room.width * (0.15 + 0.19 * e);
  b.x = cx + Math.sin(b.age * rate) * ampX;
  b.y = BOSS_TUNING.y - (e - 0.5) * BOSS_TUNING.energyLift + Math.sin(b.age * (1.2 + e)) * (8 + 8 * e);

  // CADA batida (onset) de um canal ativo dispara o ataque daquele instrumento.
  // Sem cooldown e sem padrão inventado: o ritmo é o da música e a força vem da
  // intensidade do canal (alto/baixo) + força do acento da batida.
  // Durante a transição de fase (invuln) o chefe "carrega" e segura os ataques.
  if (state.bullets.length < BOSS_TUNING.bulletCap && b.invuln <= 0) {
    const rhythm = rhythmFor(state, prevTime, musicTime);
    for (const c of CHANNEL_IDS) {
      if (!frame.active[c]) continue;
      const fresh = rhythm.fresh[c]!;
      if (fresh.length === 0) continue;
      let accent = 0;
      for (const bt of fresh) accent = Math.max(accent, bt.strength);
      bossAttack(state, b, c, clamp(frame.intensity[c], 0, 1), accent);
    }
  }

  // dano de contato com o corpo do chefe
  if (b.contactCd <= 0 && p.invuln <= 0) {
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
    shocks: state.shocks.map((s) => [s.x, s.y, s.r, s.hit]),
    boss: state.boss ? [Math.round(state.boss.hp), Math.round(state.boss.x), Math.round(state.boss.y), state.boss.phaseIndex] : null,
    stats: state.stats,
    combo: state.combo,
  });
}

export { ABILITIES, ENEMY_ORDER, SHRINE_Y };
export type { AbilityId };
export type { InputState };
