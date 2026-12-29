/**
 * IA de movimento do chefe "A Música" (pura e determinística, sem RNG/DOM).
 *
 * O corpo do chefe não faz mais só um vai-e-vem: ele analisa o RMS (energia) da
 * música em dois envelopes — `fast` (reage em ~0,1 s a ataques/crescendos) e
 * `slow` (tendência de ~0,9 s) — e escolhe o movimento como um diretor de cena:
 *
 *  - drift   (calmo, slow < 0,30): flutua devagar e baixo perto do centro.
 *  - glide   (médio): arcos amplos de um lado ao outro, com bojo para cima/baixo
 *            alternado; passa pelo lado do jogador e cruza para o lado oposto.
 *  - figure8 (energia sustentada, slow >= 0,62): dois laços em figura-8, largos,
 *            no alto da tela; alterna o sentido e dá um arco de respiro a cada ~6,5 s.
 *  - sweep   (crescendo moderado: fast - slow >= 0,12, sem pico de energia):
 *            investida rápida em arco baixo atravessando a arena na direção do
 *            jogador, com recarga depois.
 *  - dive    (crescendo forte: fast - slow >= 0,24 ou energia >= 0,80 com
 *            fast - slow >= 0,12): sobe, AVISA no chão a coluna do jogador (alvo
 *            limitado pelo alcance), mergulha até perto do chão e volta a subir;
 *            recarga maior.
 *
 * O corpo continua sendo um perigo de contato: o mergulho alcança quem está no
 * chão, os arcos rasantes passam na altura das plataformas. A energia também
 * define a altura base (forte = mais alto; calmo = mais baixo) e a agitação.
 */
import type { Frame } from './types';

export type BossMotionMode = 'drift' | 'glide' | 'figure8' | 'sweep' | 'dive';

export interface BossTrailPoint {
  x: number;
  y: number;
  /** Idade em segundos (0 = agora). */
  age: number;
}

export interface BossMotionInput {
  /** Energia (RMS) da música agora, 0..1. */
  energy: number;
  /** X do jogador (para passar perto e mirar o mergulho). */
  playerX: number;
  /** Largura da arena. */
  width: number;
}

export interface BossMotion {
  x: number;
  y: number;
  mode: BossMotionMode;
  /** Tempo no modo atual (s). */
  modeTime: number;
  /** Duração planejada do modo (s). */
  modeDur: number;
  /** Sub-fases do mergulho: aviso (seg1) e queda (seg2), em segundos. */
  seg1: number;
  seg2: number;
  /** Envelopes do RMS: rápido (ataque/crescendo) e lento (tendência). */
  fast: number;
  slow: number;
  /** Crescendo agora: fast - slow (positivo = música subindo). */
  rise: number;
  /** Recarga até o próximo golpe de corpo (investida/mergulho), s. */
  cooldown: number;
  /** Fase das oscilações (deriva / figura-8). */
  phase: number;
  /** Sentido do movimento (1 direita, -1 esquerda). */
  dir: number;
  /** Sequência de arcos (alterna lados, alturas e bojo). */
  seq: number;
  /** Origem e destino do movimento atual. */
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Ponto de controle vertical do arco (investida) / ápice (mergulho). */
  arcY: number;
  /** Bojo vertical do arco de planeio (px; positivo = desce). */
  bulge: number;
  /** Rastro recente para o render (mais novo no fim). */
  trail: BossTrailPoint[];
}

export const BOSS_MOTION = {
  /** Constante de tempo do envelope rápido (ataque/crescendo), s. */
  fastTau: 0.09,
  /** Constante de tempo do envelope lento (tendência), s. */
  slowTau: 0.85,
  /** Crescimento do RMS (fast - slow) que dispara uma investida. */
  riseSweep: 0.12,
  /** Crescimento do RMS que dispara um mergulho no jogador (rampa forte, sem precisar de energia alta). */
  riseDive: 0.24,
  /** Energia (RMS) imediata a partir da qual um crescimento já vira mergulho (pico forte). */
  peakFast: 0.8,
  /** Energia lenta a partir da qual entra em figura-8. */
  loudSlow: 0.62,
  /** Histerese: abaixo disso sai da figura-8. */
  loudExit: 0.54,
  /** Energia lenta abaixo da qual fica em deriva (calmo). */
  calmSlow: 0.3,
  /** Histerese: acima disso sai da deriva para planar. */
  calmExit: 0.38,
  driftSpeed: 70,
  glideSpeedMin: 130,
  glideSpeedMax: 320,
  /** Duração de uma figura-8 antes do arco de respiro (s). */
  figureDur: 6.5,
  /** Tempo de mistura ao entrar/sair da figura-8 (s). */
  figureBlend: 0.55,
  sweepSpeedMin: 260,
  sweepSpeedMax: 470,
  sweepCooldown: 0.85,
  /** Aviso do mergulho antes de cair (s). */
  diveAim: 0.32,
  /** Alcance horizontal máximo do mergulho a partir de onde ele começou (px). */
  diveReach: 300,
  diveStrikeSpeed: 620,
  diveStrikeMin: 0.2,
  diveStrikeMax: 0.6,
  /** Tempo para voltar a subir depois da queda (s). */
  diveRise: 0.55,
  diveCooldown: 1.2,
  /** Limites verticais do centro do corpo (px). */
  yMin: 432,
  yMax: 580,
  /** Teto do y nos arcos/planeio: mantém o corpo acima da faixa de contato de quem está no chão (só o mergulho desce). */
  glideYMax: 548,
  /** Altura base do corpo quando a energia lenta é 0,5 (px). */
  baseY: 505,
  /** Quanto a energia lenta levanta (positivo) ou abaixa (negativo) o corpo (px). */
  baseLift: 62,
  /** Margem lateral da arena (px). */
  edge: 68,
  trailLife: 0.42,
  trailStep: 16,
} as const;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** Altura de flutuação: música forte = mais alto na tela; calma = mais baixo. */
function baseHeight(slow: number): number {
  return BOSS_MOTION.baseY + (0.5 - clamp(slow, 0, 1)) * BOSS_MOTION.baseLift;
}

export function createBossMotion(x: number, y: number): BossMotion {
  return {
    x,
    y,
    mode: 'drift',
    modeTime: 0,
    modeDur: 0,
    seg1: 0,
    seg2: 0,
    fast: 0,
    slow: 0,
    rise: 0,
    cooldown: 0,
    phase: 0,
    dir: 1,
    seq: 0,
    fromX: x,
    fromY: y,
    toX: x,
    toY: y,
    arcY: y,
    bulge: 0,
    trail: [],
  };
}

/** Conforto: o chefe já nasce com os envelopes no patamar pedido (1º frame sem salto). */
export function primeBossMotion(m: BossMotion, energy: number): void {
  const e = clamp(energy, 0, 1);
  m.fast = e;
  m.slow = e;
  m.rise = 0;
}

function enterDrift(m: BossMotion): void {
  if (m.mode === 'drift') return;
  m.mode = 'drift';
  m.modeTime = 0;
  m.modeDur = 0;
  m.bulge = 0;
}

/** Arco amplo de um lado ao outro, passando pelo lado do jogador ou cruzando para o oposto. */
function beginGlide(m: BossMotion, input: BossMotionInput, xmin: number, xmax: number): void {
  const W = input.width;
  const cx = W / 2;
  const slow = clamp(m.slow, 0, 1);
  const fast = clamp(m.fast, 0, 1);
  m.mode = 'glide';
  m.modeTime = 0;
  m.fromX = m.x;
  m.fromY = m.y;
  m.seq += 1;
  const playerSide = input.playerX >= cx ? 1 : -1;
  // alterna: passa pelo lado do jogador (caça de leve) e cruza para o lado oposto
  let side = m.seq % 2 === 1 ? playerSide : -playerSide;
  const reach = (0.22 + 0.14 * slow) * W;
  let tx = clamp(input.playerX + side * reach, xmin, xmax);
  if (Math.abs(tx - m.x) < 0.28 * W) {
    side = -side;
    tx = clamp(input.playerX + side * reach, xmin, xmax);
    if (Math.abs(tx - m.x) < 0.28 * W) tx = m.x <= cx ? xmax : xmin;
  }
  m.dir = side;
  m.toX = tx;
  const yBand = 10 + 16 * fast;
  m.toY = clamp(
    baseHeight(slow) + (m.seq % 2 === 0 ? 1 : -1) * yBand,
    BOSS_MOTION.yMin + 20,
    BOSS_MOTION.glideYMax - 20,
  );
  // bojo do arco: alterna subindo e descendo, mais amplo quando a música está forte
  const bulge = 40 + 34 * fast;
  m.bulge = (m.seq % 2 === 0 ? 1 : -1) * bulge;
  const dist = Math.abs(tx - m.x);
  const cruise = BOSS_MOTION.glideSpeedMin + (BOSS_MOTION.glideSpeedMax - BOSS_MOTION.glideSpeedMin) * slow;
  m.modeDur = clamp(dist / cruise, 0.9, 3.4);
}

/** Figura-8 larga no alto: entra no ponto do laço mais perto de onde o corpo está. */
function beginFigure8(m: BossMotion, input: BossMotionInput): void {
  const W = input.width;
  const cx = W / 2;
  const slow = clamp(m.slow, 0, 1);
  m.mode = 'figure8';
  m.modeTime = 0;
  m.modeDur = BOSS_MOTION.figureDur;
  m.fromX = m.x;
  m.fromY = m.y;
  m.dir = -m.dir; // alterna o sentido do laço a cada figura-8
  const ax = Math.max(
    120,
    Math.min(W / 2 - BOSS_MOTION.edge - 24, 210 + 150 * slow),
  );
  let p = Math.asin(clamp((m.x - cx) / ax, -1, 1));
  if (m.dir < 0) p = Math.PI - p;
  m.phase = p;
}

/** Investida em arco baixo na direção do jogador (crescendo do RMS). */
function beginSweep(m: BossMotion, input: BossMotionInput, xmin: number, xmax: number): void {
  const W = input.width;
  const cx = W / 2;
  const fast = clamp(m.fast, 0, 1);
  m.mode = 'sweep';
  m.modeTime = 0;
  m.fromX = m.x;
  m.fromY = m.y;
  const toPlayer = input.playerX >= m.x ? 1 : -1;
  let dir = toPlayer;
  const reach = (0.22 + 0.14 * fast) * W;
  let tx = clamp(input.playerX + dir * reach, xmin, xmax);
  if (Math.abs(tx - m.x) < 0.32 * W) {
    dir = -toPlayer;
    tx = clamp(input.playerX + dir * reach, xmin, xmax);
    if (Math.abs(tx - m.x) < 0.32 * W) tx = m.x <= cx ? xmax : xmin;
  }
  m.dir = dir;
  m.toX = tx;
  const base = baseHeight(clamp(m.slow, 0, 1));
  m.toY = clamp(base + 6, BOSS_MOTION.yMin, BOSS_MOTION.yMax - 40);
  m.arcY = clamp(base + 34, 480, 532); // passa mais baixo no meio (altura das plataformas)
  const dist = Math.abs(tx - m.x);
  const speed = BOSS_MOTION.sweepSpeedMin + (BOSS_MOTION.sweepSpeedMax - BOSS_MOTION.sweepSpeedMin) * fast;
  m.modeDur = clamp(dist / speed, 0.62, 1.7);
}

/** Mergulho no jogador (pico forte do RMS): sobe, avisa a coluna e desce perto do chão. */
function beginDive(m: BossMotion, input: BossMotionInput, xmin: number, xmax: number): void {
  const fast = clamp(m.fast, 0, 1);
  m.mode = 'dive';
  m.modeTime = 0;
  m.fromX = m.x;
  m.fromY = m.y;
  m.seg1 = BOSS_MOTION.diveAim;
  m.seg2 = 0;
  m.toX = clamp(input.playerX, Math.max(xmin, m.fromX - BOSS_MOTION.diveReach), Math.min(xmax, m.fromX + BOSS_MOTION.diveReach));
  m.toY = clamp(566 + 10 * fast, BOSS_MOTION.yMin, BOSS_MOTION.yMax);
  m.arcY = Math.max(BOSS_MOTION.yMin + 6, Math.min(m.fromY, baseHeight(clamp(m.slow, 0, 1))) - 46);
  m.modeDur = BOSS_MOTION.diveAim + BOSS_MOTION.diveStrikeMin + BOSS_MOTION.diveRise;
}

/** Sai de um golpe de corpo e escolhe o modo de base que a energia lenta pede. */
function enterBase(m: BossMotion, input: BossMotionInput, xmin: number, xmax: number): void {
  const slow = clamp(m.slow, 0, 1);
  if (slow >= BOSS_MOTION.loudSlow) {
    beginFigure8(m, input);
  } else if (slow >= BOSS_MOTION.calmSlow) {
    beginGlide(m, input, xmin, xmax);
  } else {
    enterDrift(m);
  }
}

function steer(m: BossMotion, tx: number, ty: number, speed: number, dt: number): void {
  const dx = tx - m.x;
  const dy = ty - m.y;
  const d = Math.hypot(dx, dy);
  const maxStep = speed * dt;
  if (d <= maxStep || d < 1e-6) {
    m.x = tx;
    m.y = ty;
    return;
  }
  m.x += (dx / d) * maxStep;
  m.y += (dy / d) * maxStep;
}

function updateDrift(m: BossMotion, dt: number, input: BossMotionInput, slow: number): void {
  const cx = input.width / 2;
  m.phase += dt * (0.35 + 0.45 * slow);
  const tx = cx + Math.sin(m.phase) * (70 + 130 * slow);
  const ty = baseHeight(slow) + Math.sin(m.phase * 1.7) * 10;
  steer(m, tx, ty, BOSS_MOTION.driftSpeed, dt);
}

function updateGlide(m: BossMotion): void {
  const u = clamp(m.modeTime / Math.max(1e-3, m.modeDur), 0, 1);
  const e = smooth(u);
  m.x = lerp(m.fromX, m.toX, e);
  m.y = clamp(lerp(m.fromY, m.toY, e) + m.bulge * Math.sin(Math.PI * u), BOSS_MOTION.yMin, BOSS_MOTION.glideYMax);
}

function updateFigure8(m: BossMotion, dt: number, input: BossMotionInput, slow: number): void {
  const W = input.width;
  const cx = W / 2;
  const fast = clamp(m.fast, 0, 1);
  const ax = Math.max(120, Math.min(W / 2 - BOSS_MOTION.edge - 24, 210 + 150 * slow));
  const ay = 30 + 34 * fast;
  const omega = 0.55 + 0.5 * fast;
  m.phase += dt * omega * m.dir;
  const px = cx + Math.sin(m.phase) * ax;
  const py = baseHeight(slow) + Math.sin(m.phase * 2) * ay;
  const w = smooth(m.modeTime / BOSS_MOTION.figureBlend);
  m.x = lerp(m.fromX, px, w);
  m.y = lerp(m.fromY, py, w);
}

function updateSweep(m: BossMotion): void {
  const u = clamp(m.modeTime / Math.max(1e-3, m.modeDur), 0, 1);
  const e = smooth(u);
  const inv = 1 - e;
  m.x = lerp(m.fromX, m.toX, e);
  m.y = inv * inv * m.fromY + 2 * inv * e * m.arcY + e * e * m.toY;
}

function updateDive(m: BossMotion, input: BossMotionInput, xmin: number, xmax: number): void {
  const aim = m.seg1;
  if (m.modeTime < aim) {
    // AVISO: sobe um pouco e mantém o alvo (limitado pelo alcance) colado no jogador
    m.toX = clamp(
      input.playerX,
      Math.max(xmin, m.fromX - BOSS_MOTION.diveReach),
      Math.min(xmax, m.fromX + BOSS_MOTION.diveReach),
    );
    const u = smooth(m.modeTime / Math.max(1e-3, aim));
    m.x = m.fromX;
    m.y = lerp(m.fromY, m.arcY, u);
    m.seg2 = 0;
    m.modeDur = aim + BOSS_MOTION.diveStrikeMin + BOSS_MOTION.diveRise;
    return;
  }
  if (m.seg2 <= 0) {
    // QUEDA: trava o alvo e mede o tempo até ele (limitado entre min e max)
    const dist = Math.hypot(m.toX - m.x, m.toY - m.y);
    m.seg2 = clamp(dist / BOSS_MOTION.diveStrikeSpeed, BOSS_MOTION.diveStrikeMin, BOSS_MOTION.diveStrikeMax);
    m.modeDur = aim + m.seg2 + BOSS_MOTION.diveRise;
    m.arcY = m.y; // ápice (origem da queda)
    m.fromX = m.x;
  }
  const lockX = m.toX;
  if (m.modeTime < aim + m.seg2) {
    const u = smooth((m.modeTime - aim) / m.seg2);
    m.x = lerp(m.fromX, lockX, u);
    m.y = lerp(m.arcY, m.toY, u);
    return;
  }
  // VOLTA: sobe de novo até a altura base
  const u = smooth((m.modeTime - aim - m.seg2) / BOSS_MOTION.diveRise);
  m.x = lockX;
  m.y = lerp(m.toY, baseHeight(clamp(m.slow, 0, 1)), u);
}

/** Avança a IA de movimento um passo (dt em segundos) e devolve a nova posição em m.x/m.y. */
export function stepBossMotion(m: BossMotion, dt: number, input: BossMotionInput): void {
  if (!(dt > 0)) return;
  const e = clamp(input.energy, 0, 1);
  m.fast += (e - m.fast) * (1 - Math.exp(-dt / BOSS_MOTION.fastTau));
  m.slow += (e - m.slow) * (1 - Math.exp(-dt / BOSS_MOTION.slowTau));
  m.rise = m.fast - m.slow;
  if (m.cooldown > 0) m.cooldown = Math.max(0, m.cooldown - dt);
  const slow = clamp(m.slow, 0, 1);
  const xmin = BOSS_MOTION.edge;
  const xmax = Math.max(xmin + 1, input.width - BOSS_MOTION.edge);
  m.modeTime += dt;

  const power = m.mode === 'sweep' || m.mode === 'dive';
  if (power) {
    if (m.modeTime >= m.modeDur - 1e-9) {
      m.cooldown = m.mode === 'dive' ? BOSS_MOTION.diveCooldown : BOSS_MOTION.sweepCooldown;
      enterBase(m, input, xmin, xmax);
    }
  } else if (
    m.cooldown <= 0 &&
    m.rise >= BOSS_MOTION.riseSweep &&
    (m.rise >= BOSS_MOTION.riseDive || e >= BOSS_MOTION.peakFast)
  ) {
    // crescendo forte (rampa acentuada ou pico de energia): mergulho no jogador com aviso
    beginDive(m, input, xmin, xmax);
  } else if (m.cooldown <= 0 && m.rise >= BOSS_MOTION.riseSweep) {
    // crescendo moderado: investida rasante
    beginSweep(m, input, xmin, xmax);
  } else if (m.mode === 'drift') {
    if (slow >= BOSS_MOTION.loudSlow) beginFigure8(m, input);
    else if (slow >= BOSS_MOTION.calmExit) beginGlide(m, input, xmin, xmax);
  } else if (m.mode === 'glide') {
    if (slow >= BOSS_MOTION.loudSlow && m.modeTime > 1.1) beginFigure8(m, input);
    else if (slow <= BOSS_MOTION.calmSlow && m.modeTime > 0.6) enterDrift(m);
    else if (m.modeTime >= m.modeDur) beginGlide(m, input, xmin, xmax);
  } else {
    // figure-8
    if (slow <= BOSS_MOTION.loudExit) enterBase(m, input, xmin, xmax);
    else if (m.modeTime >= m.modeDur) beginGlide(m, input, xmin, xmax);
  }

  switch (m.mode) {
    case 'drift':
      updateDrift(m, dt, input, slow);
      break;
    case 'glide':
      updateGlide(m);
      break;
    case 'figure8':
      updateFigure8(m, dt, input, slow);
      break;
    case 'sweep':
      updateSweep(m);
      break;
    case 'dive':
      updateDive(m, input, xmin, xmax);
      break;
  }
  m.x = clamp(m.x, xmin, xmax);
  m.y = clamp(m.y, BOSS_MOTION.yMin, BOSS_MOTION.yMax);

  // rastro para o render: envelhece e descarta os pontos antigos
  for (const p of m.trail) p.age += dt;
  while (m.trail.length > 0 && m.trail[0]!.age > BOSS_MOTION.trailLife) m.trail.shift();
  const last = m.trail[m.trail.length - 1];
  if (!last || Math.hypot(m.x - last.x, m.y - last.y) >= BOSS_MOTION.trailStep) {
    m.trail.push({ x: m.x, y: m.y, age: 0 });
    if (m.trail.length > 24) m.trail.shift();
  }
}

/** Nome legível do modo atual (para HUD/debug). */
export function bossMotionModeLabel(mode: BossMotionMode): string {
  switch (mode) {
    case 'drift':
      return 'deriva';
    case 'glide':
      return 'arcos';
    case 'figure8':
      return 'figura-8';
    case 'sweep':
      return 'investida';
    case 'dive':
      return 'mergulho';
  }
}

/** Atalho de tipagem para quem só tem o Frame (testes). */
export type BossMotionEnergy = Pick<Frame, 'energy'>;
