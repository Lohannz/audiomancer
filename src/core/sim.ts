import { frameAt, sectionAt } from './analysis';
import { strikeAt } from './rhythm';
import { ENEMIES, ENEMY_ORDER } from './enemies';
import { createRng, pickWeighted } from './rng';
import {
  CHANNEL_IDS,
  type ChannelId,
  type Frame,
  type InputState,
  type Section,
  type Timeline,
} from './types';

export const ARENA_W = 1280;
export const ARENA_H = 720;
export const ARENA_MARGIN = 44;
export const MAX_ENEMIES = 28;

export const PLAYER_SPEED = 280;
export const PLAYER_RADIUS = 13;
export const PLAYER_HP = 100;

export const PLAYER_BULLET_SPEED = 820;
export const PLAYER_BULLET_RADIUS = 4;
export const PLAYER_BULLET_DAMAGE = 14;
export const PLAYER_BULLET_LIFE = 1.25;
export const PLAYER_FIRE_CD = 0.14;

export const DASH_SPEED = 860;
export const DASH_TIME = 0.16;
export const DASH_CD = 1.15;
export const DASH_INVULN = 0.22;
/** Janela de invulnerabilidade após tomar dano (evita dano empilhado de vários mobs). */
export const HIT_INVULN = 0.55;

export const ENEMY_BULLET_SPEED = 255;
export const ENEMY_BULLET_RADIUS = 6;
export const ENEMY_BULLET_LIFE = 3.6;

export interface Player {
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  /** Direção normalizada da mira */
  aimX: number;
  aimY: number;
  dashCd: number;
  dashT: number;
  dashDirX: number;
  dashDirY: number;
  invuln: number;
  fireCd: number;
  hitFlash: number;
  /**
   * 0 normal; >0.5 = no meio do dash; -1 = escudo do dash (i-frames)
   */
  invulnerableT: number;
}

export interface Enemy {
  id: number;
  cls: ChannelId;
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  /** Impulso (lunge/dash) próprio, com atrito; persiste se o canal calar */
  ivx: number;
  ivy: number;
  vx: number;
  vy: number;
  age: number;
  active: boolean;
  intensity: number;
  attackCd: number;
  contactCd: number;
  hitFlash: number;
  phase: number;
  orbitDir: number;
}

export interface Bullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  damage: number;
  friendly: boolean;
  cls: ChannelId | null;
}

export type SimEvent =
  | { type: 'shoot'; x: number; y: number; angle: number }
  | { type: 'hit'; x: number; y: number; cls: ChannelId }
  | { type: 'kill'; x: number; y: number; cls: ChannelId; gain: number }
  | { type: 'spawn'; x: number; y: number; cls: ChannelId }
  | { type: 'enemyShoot'; x: number; y: number; cls: ChannelId }
  | { type: 'hurt'; x: number; y: number; amount: number }
  | { type: 'dash'; x: number; y: number }
  | { type: 'win' }
  | { type: 'lose' };

export type SimStatus = 'playing' | 'won' | 'dead';

export interface Stats {
  score: number;
  kills: number;
  killsByClass: Record<ChannelId, number>;
  shotsFired: number;
  hits: number;
  damageTaken: number;
}

export interface GameState {
  timeline: Timeline;
  time: number;
  status: SimStatus;
  arenaW: number;
  arenaH: number;
  player: Player;
  enemies: Enemy[];
  bullets: Bullet[];
  events: SimEvent[];
  stats: Stats;
  combo: number;
  comboTimer: number;
  /** Contagem viva por classe (para respeitar maxAlive) */
  classCounts: Record<ChannelId, number>;
  nextId: number;
  nextSpawnIn: number;
  rng: () => number;
  seed: number;
}

function emptyCounts(): Record<ChannelId, number> {
  return { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
}

export interface GameOptions {
  seed?: number;
  arenaW?: number;
  arenaH?: number;
}

export function createGame(timeline: Timeline, opts: GameOptions = {}): GameState {
  const seed = opts.seed ?? 0x5eed;
  const arenaW = opts.arenaW ?? ARENA_W;
  const arenaH = opts.arenaH ?? ARENA_H;
  return {
    timeline,
    time: 0,
    status: 'playing',
    arenaW,
    arenaH,
    player: {
      x: arenaW / 2,
      y: arenaH / 2,
      radius: PLAYER_RADIUS,
      hp: PLAYER_HP,
      maxHp: PLAYER_HP,
      aimX: 1,
      aimY: 0,
      dashCd: 0,
      dashT: 0,
      dashDirX: 1,
      dashDirY: 0,
      invuln: 0,
      fireCd: 0,
      hitFlash: 0,
      invulnerableT: 0,
    },
    enemies: [],
    bullets: [],
    events: [],
    stats: {
      score: 0,
      kills: 0,
      killsByClass: emptyCounts(),
      shotsFired: 0,
      hits: 0,
      damageTaken: 0,
    },
    combo: 0,
    comboTimer: 0,
    classCounts: emptyCounts(),
    nextId: 1,
    nextSpawnIn: 0.35,
    rng: createRng(seed),
    seed,
  };
}

/** Um passo fixo da simulação (idealmente dt = 1/60). Determinístico. */
export function stepGame(state: GameState, dt: number, input: InputState): void {
  state.events = [];
  if (state.status !== 'playing') return;

  state.time += dt;
  if (state.time >= state.timeline.duration) {
    state.time = state.timeline.duration;
    state.status = 'won';
    state.events.push({ type: 'win' });
    return;
  }

  const frame = frameAt(state.timeline, state.time);
  const section = sectionAt(state.timeline, state.time);
  updatePlayer(state, dt, input);
  if (checkDeath(state)) return;
  updateSpawner(state, dt, frame, section);
  updateEnemies(state, dt, frame);
  if (checkDeath(state)) return;
  updateBullets(state, dt);
  if (checkDeath(state)) return;
  decayTimers(state, dt);
}

function checkDeath(state: GameState): boolean {
  if (state.status !== 'dead') return false;
  if (!state.events.some((e) => e.type === 'lose')) state.events.push({ type: 'lose' });
  return true;
}

function updatePlayer(state: GameState, dt: number, input: InputState): void {
  const p = state.player;
  p.dashCd = Math.max(0, p.dashCd - dt);
  p.invuln = Math.max(0, p.invuln - dt);
  p.fireCd = Math.max(0, p.fireCd - dt);
  p.hitFlash = Math.max(0, p.hitFlash - dt);

  // Mira: do jogador para o ponto informado (mundo)
  const ax = input.aimX - p.x;
  const ay = input.aimY - p.y;
  const alen = Math.hypot(ax, ay);
  if (alen > 1e-3) {
    p.aimX = ax / alen;
    p.aimY = ay / alen;
  }

  // Movimento
  let mx = input.moveX;
  let my = input.moveY;
  const mlen = Math.hypot(mx, my);
  if (mlen > 1) {
    mx /= mlen;
    my /= mlen;
  }

  // Dash
  if (input.dash && p.dashCd <= 0 && p.dashT <= 0) {
    if (mlen > 0.1) {
      p.dashDirX = mx / mlen;
      p.dashDirY = my / mlen;
    } else {
      p.dashDirX = p.aimX;
      p.dashDirY = p.aimY;
    }
    p.dashT = DASH_TIME;
    p.dashCd = DASH_CD;
    p.invuln = Math.max(p.invuln, DASH_INVULN);
    state.events.push({ type: 'dash', x: p.x, y: p.y });
  }

  if (p.dashT > 0) {
    p.dashT = Math.max(0, p.dashT - dt);
    p.x += p.dashDirX * DASH_SPEED * dt;
    p.y += p.dashDirY * DASH_SPEED * dt;
  } else {
    p.x += mx * PLAYER_SPEED * dt;
    p.y += my * PLAYER_SPEED * dt;
  }

  // Limites da arena
  const minX = ARENA_MARGIN + p.radius;
  const maxX = state.arenaW - ARENA_MARGIN - p.radius;
  const minY = ARENA_MARGIN + p.radius;
  const maxY = state.arenaH - ARENA_MARGIN - p.radius;
  p.x = Math.min(maxX, Math.max(minX, p.x));
  p.y = Math.min(maxY, Math.max(minY, p.y));

  // Tiro livre (sem relação com o beat)
  if (input.shoot && p.fireCd <= 0) {
    p.fireCd = PLAYER_FIRE_CD;
    state.bullets.push({
      x: p.x + p.aimX * (p.radius + 6),
      y: p.y + p.aimY * (p.radius + 6),
      vx: p.aimX * PLAYER_BULLET_SPEED,
      vy: p.aimY * PLAYER_BULLET_SPEED,
      radius: PLAYER_BULLET_RADIUS,
      life: PLAYER_BULLET_LIFE,
      damage: PLAYER_BULLET_DAMAGE,
      friendly: true,
      cls: null,
    });
    state.stats.shotsFired++;
    state.events.push({ type: 'shoot', x: p.x, y: p.y, angle: Math.atan2(p.aimY, p.aimX) });
  }
}

function spawnInterval(frame: Frame, section: Section): number {
  const base = 1.15 - 0.73 * frame.energy; // 1.15s (calmo) → 0.42s (cheio)
  const factor =
    section.label === 'respiro' ? 1.45 : section.label === 'pulso' ? 1.1 : section.label === 'climax' ? 0.88 : 1;
  return base * factor;
}

function chooseEnemyClass(state: GameState, frame: Frame, section: Section): ChannelId | null {
  const items: ChannelId[] = [];
  const weights: number[] = [];
  for (const c of CHANNEL_IDS) {
    if (state.classCounts[c] >= ENEMIES[c].maxAlive) continue;
    if (!frame.active[c]) continue;
    items.push(c);
    weights.push((section.mix[c] + 0.06) * (0.2 + frame.intensity[c]));
  }
  return pickWeighted(state.rng, items, weights);
}

function updateSpawner(state: GameState, dt: number, frame: Frame, section: Section): void {
  state.nextSpawnIn -= dt;
  if (state.nextSpawnIn > 0) return;
  state.nextSpawnIn = 0;

  if (state.enemies.length >= MAX_ENEMIES) {
    state.nextSpawnIn = 0.2;
    return;
  }
  const cls = chooseEnemyClass(state, frame, section);
  if (!cls) {
    state.nextSpawnIn = 0.18;
    return;
  }
  spawnEnemy(state, cls);
  const spread = 0.85 + state.rng() * 0.3;
  state.nextSpawnIn = spawnInterval(frame, section) * spread;
}

function spawnEnemy(state: GameState, cls: ChannelId): void {
  const def = ENEMIES[cls];
  const rng = state.rng;
  const pad = ARENA_MARGIN + def.radius + 6;
  const innerW = state.arenaW - pad * 2;
  const innerH = state.arenaH - pad * 2;
  const edge = Math.floor(rng() * 4) % 4;
  let x = 0;
  let y = 0;
  if (edge === 0) {
    x = pad + rng() * innerW;
    y = pad;
  } else if (edge === 1) {
    x = state.arenaW - pad;
    y = pad + rng() * innerH;
  } else if (edge === 2) {
    x = pad + rng() * innerW;
    y = state.arenaH - pad;
  } else {
    x = pad;
    y = pad + rng() * innerH;
  }
  const enemy: Enemy = {
    id: state.nextId++,
    cls,
    x,
    y,
    radius: def.radius,
    hp: def.hp,
    maxHp: def.hp,
    ivx: 0,
    ivy: 0,
    vx: 0,
    vy: 0,
    age: 0,
    active: false,
    intensity: 0,
    attackCd: 0,
    contactCd: 0,
    hitFlash: 0,
    phase: rng() * Math.PI * 2,
    orbitDir: rng() < 0.5 ? -1 : 1,
  };
  state.enemies.push(enemy);
  state.classCounts[cls]++;
  state.events.push({ type: 'spawn', x, y, cls });
}

function updateEnemies(state: GameState, dt: number, frame: Frame): void {
  const p = state.player;
  const defs = ENEMIES;
  for (const e of state.enemies) {
    const def = defs[e.cls];
    e.age += dt;
    e.attackCd = Math.max(0, e.attackCd - dt);
    e.contactCd = Math.max(0, e.contactCd - dt);
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    e.intensity = frame.intensity[e.cls];
    e.active = frame.active[e.cls];
    // batida exata do passo: olhar só o frame de análise mais próximo perdia 1 em cada 25
    const onset = strikeAt(state.timeline, e.cls, state.time - dt, state.time);
    const i = e.intensity;

    const dx = p.x - e.x;
    const dy = p.y - e.y;
    const dist = Math.hypot(dx, dy);
    const nx = dist > 1e-3 ? dx / dist : 1;
    const ny = dist > 1e-3 ? dy / dist : 0;

    // Aceleração base só existe com o canal ativo; canal calado = base 0 (congela)
    let bx = 0;
    let by = 0;
    if (e.active) {
      if (e.cls === 'basser') {
        const sp = def.speed * (0.3 + 0.95 * i);
        bx = nx * sp;
        by = ny * sp;
      } else if (e.cls === 'guiter') {
        const sp = def.speed * (0.35 + 0.9 * i);
        bx = nx * sp;
        by = ny * sp;
        if (onset > 0.35 && e.attackCd <= 0 && dist < 340 && dist > 20) {
          e.ivx += nx * 430;
          e.ivy += ny * 430;
          e.attackCd = 0.26;
        }
      } else if (e.cls === 'synth') {
        const sp = def.speed * (0.35 + 0.8 * i);
        const desired = 225;
        const radial = dist > 1e-3 ? (dist - desired) / desired : 0;
        const tx = -ny * e.orbitDir;
        const ty = nx * e.orbitDir;
        bx = (nx * radial * 1.5 + tx * 0.9) * sp;
        by = (ny * radial * 1.5 + ty * 0.9) * sp;
        const blen = Math.hypot(bx, by);
        const maxLen = sp * 1.25;
        if (blen > maxLen) {
          bx = (bx / blen) * maxLen;
          by = (by / blen) * maxLen;
        }
        if (onset > 0.35 && e.attackCd <= 0 && dist < 640) {
          e.attackCd = 0.42;
          state.bullets.push({
            x: e.x + nx * (e.radius + 3),
            y: e.y + ny * (e.radius + 3),
            vx: nx * ENEMY_BULLET_SPEED,
            vy: ny * ENEMY_BULLET_SPEED,
            radius: ENEMY_BULLET_RADIUS,
            life: ENEMY_BULLET_LIFE,
            damage: def.shotDamage,
            friendly: false,
            cls: 'synth',
          });
          state.events.push({ type: 'enemyShoot', x: e.x, y: e.y, cls: 'synth' });
        }
      } else if (e.cls === 'piano') {
        // Piano: orbita o jogador e dispara notas curtas (teclas) nos onsets do canal
        const sp = def.speed * (0.35 + 0.85 * i);
        const desired = 210;
        const radial = dist > 1e-3 ? (dist - desired) / desired : 0;
        const tx = -ny * e.orbitDir;
        const ty = nx * e.orbitDir;
        bx = (nx * radial * 1.5 + tx * 0.9) * sp;
        by = (ny * radial * 1.5 + ty * 0.9) * sp;
        const blen = Math.hypot(bx, by);
        const maxLen = sp * 1.25;
        if (blen > maxLen) {
          bx = (bx / blen) * maxLen;
          by = (by / blen) * maxLen;
        }
        if (onset > 0.35 && e.attackCd <= 0 && dist < 600) {
          e.attackCd = 0.3;
          state.bullets.push({
            x: e.x + nx * (e.radius + 3),
            y: e.y + ny * (e.radius + 3),
            vx: nx * ENEMY_BULLET_SPEED * 1.15,
            vy: ny * ENEMY_BULLET_SPEED * 1.15,
            radius: ENEMY_BULLET_RADIUS,
            life: ENEMY_BULLET_LIFE * 0.9,
            damage: def.shotDamage,
            friendly: false,
            cls: 'piano',
          });
          state.events.push({ type: 'enemyShoot', x: e.x, y: e.y, cls: 'piano' });
        }
      } else if (e.cls === 'vox') {
        const angle = Math.atan2(ny, nx) + Math.sin(e.age * 10 + e.phase) * 0.9;
        const sp = def.speed * (0.35 + 0.9 * i);
        bx = Math.cos(angle) * sp;
        by = Math.sin(angle) * sp;
        if (onset > 0.35 && e.attackCd <= 0 && dist < 520) {
          e.ivx += nx * 330;
          e.ivy += ny * 330;
          e.attackCd = 0.34;
        }
      } else {
        // drummer
        const sp = def.speed * (0.35 + 0.9 * i);
        bx = nx * sp;
        by = ny * sp;
        if (onset > 0.35 && e.attackCd <= 0 && dist < 480) {
          e.ivx += nx * 560;
          e.ivy += ny * 560;
          e.attackCd = 0.14;
        }
      }
    }

    // Impulso decai sempre; se o canal calou, só o impulso ainda move (inércia curta)
    const drag = Math.exp(-dt * 6.5);
    e.ivx *= drag;
    e.ivy *= drag;
    if (Math.abs(e.ivx) < 2) e.ivx = 0;
    if (Math.abs(e.ivy) < 2) e.ivy = 0;
    e.vx = bx + e.ivx;
    e.vy = by + e.ivy;
    e.x += e.vx * dt;
    e.y += e.vy * dt;

    // Mantém dentro da arena
    const minX = ARENA_MARGIN + e.radius;
    const maxX = state.arenaW - ARENA_MARGIN - e.radius;
    const minY = ARENA_MARGIN + e.radius;
    const maxY = state.arenaH - ARENA_MARGIN - e.radius;
    if (e.x < minX) e.x = minX;
    if (e.x > maxX) e.x = maxX;
    if (e.y < minY) e.y = minY;
    if (e.y > maxY) e.y = maxY;

    // Dano de contato (mob ativo ou em investida)
    const contactDanger = e.active || Math.hypot(e.ivx, e.ivy) > 140;
    if (def.contactDamage > 0 && contactDanger && e.contactCd <= 0 && p.invuln <= 0) {
      const ddx = p.x - e.x;
      const ddy = p.y - e.y;
      const dd = Math.hypot(ddx, ddy);
      if (dd < e.radius + p.radius) {
        e.contactCd = 0.85;
        damagePlayer(state, def.contactDamage);
        if (state.status === 'dead') return;

      }
    }
  }

  // Separação suave entre inimigos (evita empilhamento)
  const enemies = state.enemies;
  for (let a = 0; a < enemies.length; a++) {
    const ea = enemies[a]!;
    for (let b = a + 1; b < enemies.length; b++) {
      const eb = enemies[b]!;
      const dx = eb.x - ea.x;
      const dy = eb.y - ea.y;
      const minDist = (ea.radius + eb.radius) * 0.9;
      if (Math.abs(dx) >= minDist || Math.abs(dy) >= minDist) continue;
      const d = Math.hypot(dx, dy);
      if (d < 1e-3 || d >= minDist) continue;
      const push = ((minDist - d) / d) * 0.25;
      ea.x -= dx * push;
      ea.y -= dy * push;
      eb.x += dx * push;
      eb.y += dy * push;
    }
  }
}

function updateBullets(state: GameState, dt: number): void {
  const p = state.player;
  listLoop: for (const b of state.bullets) {
    if (b.life <= 0) continue;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.life -= dt;
    if (
      b.life <= 0 ||
      b.x < -20 ||
      b.x > state.arenaW + 20 ||
      b.y < -20 ||
      b.y > state.arenaH + 20
    ) {
      b.life = 0;
      continue;
    }

    if (b.friendly) {
      for (const e of state.enemies) {
        if (e.hp <= 0) continue;
        const dx = e.x - b.x;
        const dy = e.y - b.y;
        const rr = e.radius + b.radius;
        if (dx * dx + dy * dy > rr * rr) continue;
        // acerto
        e.hp -= b.damage;
        e.hitFlash = 0.12;
        const def = ENEMIES[e.cls];
        state.stats.hits++;
        state.events.push({ type: 'hit', x: b.x, y: b.y, cls: e.cls });
        b.life = 0;
        if (e.hp <= 0) {
          state.stats.kills++;
          state.stats.killsByClass[e.cls]++;
          state.combo++;
          state.comboTimer = 2.2;
          const mult = 1 + 0.5 * Math.min(6, Math.floor(state.combo / 5));
          const gain = Math.round(def.score * mult);
          state.stats.score += gain;
          state.events.push({ type: 'kill', x: e.x, y: e.y, cls: e.cls, gain });
        }
        continue listLoop;
      }
    } else if (p.invuln <= 0) {
      const dx = p.x - b.x;
      const dy = p.y - b.y;
      const rr = p.radius + b.radius;
      if (dx * dx + dy * dy <= rr * rr) {
        b.life = 0;
        damagePlayer(state, b.damage);
        if (state.status === 'dead') return;
      }
    }
  }

  state.bullets = state.bullets.filter((b) => b.life > 0);
}

function damagePlayer(state: GameState, amount: number): void {
  const p = state.player;
  if (p.invuln > 0 || state.status !== 'playing') return;
  p.hp -= amount;
  p.invuln = Math.max(p.invuln, HIT_INVULN);
  p.hitFlash = 0.28;
  state.stats.damageTaken += amount;
  state.events.push({ type: 'hurt', x: p.x, y: p.y, amount });
  if (p.hp <= 0) {
    p.hp = 0;
    state.status = 'dead';
  }
}

function decayTimers(state: GameState, dt: number): void {
  if (state.comboTimer > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) {
      state.comboTimer = 0;
      state.combo = 0;
    }
  }

  // Remove mortos e atualiza contagem por classe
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

/** Snapshot puro para testes de determinismo. */
export function snapshotGame(state: GameState): string {
  return JSON.stringify({
    time: Math.round(state.time * 1e6) / 1e6,
    status: state.status,
    player: [state.player.x, state.player.y, state.player.hp],
    enemies: state.enemies.map((e) => [e.id, e.cls, e.x, e.y, e.hp]),
    bullets: state.bullets.map((b) => [b.x, b.y, b.friendly, b.life]),
    stats: state.stats,
    combo: state.combo,
  });
}

export { ENEMY_ORDER };
