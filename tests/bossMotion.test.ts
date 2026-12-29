import { describe, expect, it } from 'vitest';
import {
  BOSS_MOTION,
  bossMotionModeLabel,
  createBossMotion,
  primeBossMotion,
  stepBossMotion,
  type BossMotion,
  type BossMotionInput,
  type BossMotionMode,
} from '../src/core/bossMotion';

const DT = 1 / 60;

function input(energy: number, playerX = 640): BossMotionInput {
  return { energy, playerX, width: 1280 };
}

interface Sample {
  t: number;
  x: number;
  y: number;
  mode: BossMotionMode;
  modeTime: number;
  fast: number;
  slow: number;
  rise: number;
  dir: number;
  toX: number;
}

/** Roda a IA por `seconds` e devolve o histórico de amostras (1 por frame). */
function run(m: BossMotion, seconds: number, inp: BossMotionInput): Sample[] {
  const out: Sample[] = [];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    stepBossMotion(m, DT, inp);
    out.push({
      t: (i + 1) * DT,
      x: m.x,
      y: m.y,
      mode: m.mode,
      modeTime: m.modeTime,
      fast: m.fast,
      slow: m.slow,
      rise: m.rise,
      dir: m.dir,
      toX: m.toX,
    });
  }
  return out;
}

const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('bossMotion — IA de movimento do chefe guiada pelos envelopes do RMS', () => {
  it('calmo (RMS baixo) fica em deriva: devagar, baixo e perto do centro', () => {
    const m = createBossMotion(760, BOSS_MOTION.baseY);
    primeBossMotion(m, 0.12);
    const s = run(m, 4, input(0.12));
    expect(s.every((v) => v.mode === 'drift')).toBe(true);
    expect(s.every((v) => Number.isFinite(v.x) && Number.isFinite(v.y))).toBe(true);
    // deriva fica perto do centro e se desloca pouco (bem menos que os arcos)
    expect(Math.max(...s.map((v) => Math.abs(v.x - 640)))).toBeLessThan(260);
    expect(spread(s.map((v) => v.x))).toBeLessThan(360);
    // música calma = corpo mais baixo na tela (y maior)
    expect(avg(s.map((v) => v.y))).toBeGreaterThan(BOSS_MOTION.baseY);
    expect(spread(s.map((v) => v.y))).toBeLessThan(40);
  });

  it('RMS médio vira arcos amplos: alterna lados, sobe e desce (bojo), com a altura base intermediária', () => {
    const m = createBossMotion(760, BOSS_MOTION.baseY);
    primeBossMotion(m, 0.45);
    const s = run(m, 10, input(0.45, 640));
    expect(s.some((v) => v.mode === 'glide')).toBe(true);
    expect(s.some((v) => v.x < 640 - 120)).toBe(true);
    expect(s.some((v) => v.x > 640 + 120)).toBe(true);
    expect(spread(s.map((v) => v.y))).toBeGreaterThan(35);
    // alterna os destinos (não fica preso de um lado só)
    const targets = s.filter((v) => v.mode === 'glide' && v.modeTime <= DT * 1.5).map((v) => v.toX);
    expect(targets.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...targets) - Math.min(...targets)).toBeGreaterThan(400);
  });

  it('RMS forte e sustentado entra em figura-8: laços largos no alto, alternando o sentido', () => {
    const m = createBossMotion(760, BOSS_MOTION.baseY);
    primeBossMotion(m, 0.9);
    const s = run(m, 22, input(0.9, 640));
    expect(s.some((v) => v.mode === 'figure8')).toBe(true);
    const fig = s.filter((v) => v.mode === 'figure8');
    expect(spread(fig.map((v) => v.x))).toBeGreaterThan(300);
    expect(spread(fig.map((v) => v.y))).toBeGreaterThan(80);
    // figura-8 acontece no alto (y médio menor que a altura base)
    expect(avg(fig.map((v) => v.y))).toBeLessThan(BOSS_MOTION.baseY);
    // entradas em figura-8 depois do primeiro ciclo alternam o sentido do laço
    const entries = s.filter((v) => v.mode === 'figure8' && v.modeTime <= DT * 1.5);
    const dirs = [...new Set(entries.map((v) => v.dir))];
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(dirs.length).toBeGreaterThanOrEqual(2);
    expect(bossMotionModeLabel('figure8')).toBe('figura-8');
  });

  it('crescendo do RMS dispara investida (sweep); pico forte dispara mergulho (dive)', () => {
    // degrau moderado: fast sobe rápido, slow devagar -> rise ~0,13..0,24 -> investida
    const sweepBoss = createBossMotion(500, BOSS_MOTION.baseY);
    primeBossMotion(sweepBoss, 0.2);
    run(sweepBoss, 1, input(0.2));
    const sweep = run(sweepBoss, 2, input(0.5));
    expect(sweep.some((v) => v.mode === 'sweep')).toBe(true);
    expect(sweep.some((v) => v.rise >= BOSS_MOTION.riseSweep)).toBe(true);
    expect(sweep.some((v) => v.rise >= BOSS_MOTION.riseDive)).toBe(false);

    // degrau forte: rise passa do limiar de mergulho
    const diveBoss = createBossMotion(500, BOSS_MOTION.baseY);
    primeBossMotion(diveBoss, 0.2);
    run(diveBoss, 1, input(0.2));
    const dive = run(diveBoss, 2, input(0.95));
    expect(dive.some((v) => v.mode === 'dive')).toBe(true);
    expect(dive.some((v) => v.rise >= BOSS_MOTION.riseDive)).toBe(true);
    expect(bossMotionModeLabel('dive')).toBe('mergulho');
    expect(bossMotionModeLabel('sweep')).toBe('investida');
  });

  it('mergulho avisa no chão, trava o alvo no jogador (limitado pelo alcance), desce e volta a subir', () => {
    const m = createBossMotion(700, 470);
    primeBossMotion(m, 0.2);
    run(m, 1, input(0.2, 640));
    const s = run(m, 2.2, input(0.95, 900));
    const dive = s.filter((v) => v.mode === 'dive');
    expect(dive.length).toBeGreaterThan(0);
    const aim = dive.filter((v) => v.modeTime <= BOSS_MOTION.diveAim);
    expect(aim.length).toBeGreaterThan(4);
    // durante o aviso o corpo ainda não caiu: fica perto da altura de subida e o alvo mira o jogador
    const fromX = m.fromX;
    for (const v of aim) {
      expect(Math.abs(v.toX - 900)).toBeLessThan(1e-6);
      expect(Math.abs(v.toX - fromX)).toBeLessThanOrEqual(BOSS_MOTION.diveReach + 1e-6);
    }
    // o ápice do aviso sobe (y diminui) e depois a queda desce perto do chão
    expect(Math.min(...aim.map((v) => v.y))).toBeLessThan(BOSS_MOTION.baseY);
    expect(Math.max(...dive.map((v) => v.y))).toBeGreaterThan(560);
    // depois do mergulho o chefe volta ao modo de base (não fica preso no dive)
    expect(s[s.length - 1]!.mode).not.toBe('dive');
  });

  it('o alvo do mergulho respeita o alcance horizontal (não teleporta para o jogador longe)', () => {
    const m = createBossMotion(640, 470);
    primeBossMotion(m, 0.2);
    run(m, 1, input(0.2, 640));
    const s = run(m, 0.8, input(0.95, 1220));
    const dive = s.filter((v) => v.mode === 'dive');
    expect(dive.length).toBeGreaterThan(0);
    const fromX = m.fromX;
    expect(Math.abs(dive[0]!.toX - fromX)).toBeLessThanOrEqual(BOSS_MOTION.diveReach + 0.01);
    expect(dive[0]!.toX).toBeGreaterThan(fromX);
    expect(dive[0]!.toX).toBeLessThan(1220);
  });

  it('é determinística: mesma energia e mesmo jogador produzem a mesma trajetória', () => {
    const a = createBossMotion(760, BOSS_MOTION.baseY);
    const b = createBossMotion(760, BOSS_MOTION.baseY);
    primeBossMotion(a, 0.3);
    primeBossMotion(b, 0.3);
    for (let i = 0; i < 600; i++) {
      const e = 0.3 + 0.6 * (0.5 + 0.5 * Math.sin(i * 0.05));
      const inp = input(e, 640 + 300 * Math.sin(i * 0.02));
      stepBossMotion(a, DT, inp);
      stepBossMotion(b, DT, inp);
    }
    expect(a.x).toBe(b.x);
    expect(a.y).toBe(b.y);
    expect(a.mode).toBe(b.mode);
  });

  it('respeita os limites da arena e nunca produz NaN, mesmo com energia oscilando de 0 a 1', () => {
    const m = createBossMotion(760, BOSS_MOTION.baseY);
    primeBossMotion(m, 0.5);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 60 * 40; i++) {
      const e = 0.5 + 0.5 * Math.sin(i * 0.045) * Math.cos(i * 0.011);
      stepBossMotion(m, DT, input(Math.max(0, Math.min(1, e)), 640 + 420 * Math.sin(i * 0.007)));
      expect(Number.isFinite(m.x)).toBe(true);
      expect(Number.isFinite(m.y)).toBe(true);
      minX = Math.min(minX, m.x);
      maxX = Math.max(maxX, m.x);
      minY = Math.min(minY, m.y);
      maxY = Math.max(maxY, m.y);
    }
    expect(minX).toBeGreaterThanOrEqual(BOSS_MOTION.edge - 1e-6);
    expect(maxX).toBeLessThanOrEqual(1280 - BOSS_MOTION.edge + 1e-6);
    expect(minY).toBeGreaterThanOrEqual(BOSS_MOTION.yMin - 1e-6);
    expect(maxY).toBeLessThanOrEqual(BOSS_MOTION.yMax + 1e-6);
    // rastro limitado e com idades válidas
    expect(m.trail.length).toBeLessThanOrEqual(24);
    expect(m.trail.every((p) => p.age <= BOSS_MOTION.trailLife + 1e-6)).toBe(true);
  });
});
