import { describe, expect, it } from 'vitest';
import {
  ARENA_H,
  ARENA_W,
  createGame,
  snapshotGame,
  stepGame,
  type GameState,
} from '../src/core/sim';
import type {
  ChannelId,
  Frame,
  InputState,
  SectionLabel,
  Timeline,
} from '../src/core/types';

interface ChCfg {
  active?: (t: number) => boolean;
  intensity?: (t: number) => number;
  onset?: (t: number) => number;
}

function makeTimeline(
  duration: number,
  opts: {
    channels?: Partial<Record<ChannelId, ChCfg>>;
    energy?: number | ((t: number) => number);
    label?: SectionLabel;
    fps?: number;
  } = {},
): Timeline {
  const fps = opts.fps ?? 62.5;
  const n = Math.max(1, Math.floor(duration * fps) + 1);
  const frames: Frame[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    const intensity: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const onset: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const active: Record<ChannelId, boolean> = {
      drummer: false,
      basser: false,
      guiter: false,
      synth: false,
      vox: false,
      piano: false,
    };
    for (const c of Object.keys(opts.channels ?? {}) as ChannelId[]) {
      const cfg = opts.channels![c]!;
      intensity[c] = cfg.intensity ? cfg.intensity(t) : 0;
      onset[c] = cfg.onset ? cfg.onset(t) : 0;
      active[c] = cfg.active ? cfg.active(t) : false;
    }
    const energy = typeof opts.energy === 'function' ? opts.energy(t) : (opts.energy ?? 0.5);
    frames.push({ energy, centroid: 0.3, intensity, onset, active });
  }
  return {
    fps,
    duration,
    frames,
    sections: [
      {
        start: 0,
        end: duration,
        label: opts.label ?? 'ataque',
        energy: 0.6,
        mix: { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.2, piano: 0.2 },
      },
    ],
  };
}

const NO_INPUT: InputState = { moveX: 0, moveY: 0, aimX: 0, aimY: 0, shoot: false, dash: false };
const DT = 1 / 60;

function run(state: GameState, ticks: number, input: InputState = NO_INPUT): void {
  for (let i = 0; i < ticks; i++) stepGame(state, DT, input);
}

describe('simulação', () => {
  it('jogador se move e atira mesmo com a música toda silenciosa', () => {
    const tl = makeTimeline(30); // nenhum canal ativo
    const g = createGame(tl);
    const startX = g.player.x;
    run(g, 30, { ...NO_INPUT, moveX: 1, aimX: startX + 300, aimY: g.player.y, shoot: true });
    expect(g.player.x).toBeGreaterThan(startX + 60);
    expect(g.stats.shotsFired).toBeGreaterThanOrEqual(2);
    expect(g.enemies.length).toBe(0);
  });

  it('só nascem monstros dos canais ativos (ex.: só Synth)', () => {
    const pulse = (t: number) => (t % 0.5 < 0.05 ? 1 : 0);
    const tl = makeTimeline(6, {
      channels: { synth: { active: () => true, intensity: () => 0.8, onset: pulse } },
    });
    const g = createGame(tl);
    let enemyBullets = 0;
    for (let i = 0; i < 240; i++) {
      stepGame(g, DT, NO_INPUT);
      for (const e of g.events) if (e.type === 'enemyShoot') enemyBullets++;
    }
    expect(g.enemies.length).toBeGreaterThan(0);
    expect(g.enemies.every((e) => e.cls === 'synth')).toBe(true);
    expect(enemyBullets).toBeGreaterThan(0);
    expect(g.bullets.some((b) => !b.friendly)).toBe(true);
  });

  it('Basser se move com o baixo e congela quando o baixo cala', () => {
    const tl = makeTimeline(10, {
      channels: {
        basser: {
          active: (t) => t < 1.2,
          intensity: (t) => (t < 1.2 ? 0.9 : 0),
        },
      },
    });
    const g = createGame(tl);
    let movedWhileActive = false;
    let first: { x: number; y: number } | null = null;
    for (let i = 0; i < 70 && g.time < 1.15; i++) {
      stepGame(g, DT, NO_INPUT);
      if (!first && g.enemies[0]) first = { x: g.enemies[0].x, y: g.enemies[0].y };
      const e = g.enemies[0];
      if (e && first && Math.hypot(e.x - first.x, e.y - first.y) > 5) movedWhileActive = true;
    }
    expect(first).not.toBeNull();
    expect(movedWhileActive).toBe(true);

    // Isola um Basser e olha no período silencioso
    const one = g.enemies.find((e) => e.cls === 'basser')!;
    g.enemies = [one];
    run(g, 10, NO_INPUT); // entra no silêncio
    expect(one.active).toBe(false);
    expect(one.vx).toBe(0);
    expect(one.vy).toBe(0);
    const frozen = { x: one.x, y: one.y };
    run(g, 40, NO_INPUT);
    expect(one.x).toBe(frozen.x);
    expect(one.y).toBe(frozen.y);
  });

  it('Drummer dá impulso de dash nos onsets da percussão', () => {
    const pulse = (t: number) => (t % 0.4 < 0.05 ? 1 : 0);
    const tl = makeTimeline(6, {
      channels: { drummer: { active: () => true, intensity: () => 0.9, onset: pulse } },
    });
    const g = createGame(tl, { arenaW: 800, arenaH: 600 });
    let maxImpulse = 0;
    for (let i = 0; i < 240; i++) {
      stepGame(g, DT, NO_INPUT);
      for (const e of g.enemies) maxImpulse = Math.max(maxImpulse, Math.hypot(e.ivx, e.ivy));
    }
    expect(g.enemies.length).toBeGreaterThan(0);
    expect(g.enemies.every((e) => e.cls === 'drummer')).toBe(true);
    expect(maxImpulse).toBeGreaterThan(80);
  });

  it('projétil do jogador mata, pontua e conta combo', () => {
    const tl = makeTimeline(30);
    const g = createGame(tl);
    const targetX = g.player.x + 100;
    const targetY = g.player.y;
    g.enemies.push({
      id: 999,
      cls: 'basser',
      x: targetX,
      y: targetY,
      radius: 24,
      hp: 10,
      maxHp: 64,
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
      phase: 0,
      orbitDir: 1,
    });
    g.classCounts.basser = 1;
    run(g, 18, { ...NO_INPUT, aimX: targetX, aimY: targetY, shoot: true });
    expect(g.stats.kills).toBe(1);
    expect(g.stats.killsByClass.basser).toBe(1);
    expect(g.stats.score).toBe(30);
    expect(g.enemies.length).toBe(0);
    expect(g.stats.hits).toBeGreaterThanOrEqual(1);
  });

  it('vida zero encerra a run com lose; a música terminando encerra com win', () => {
    const tl = makeTimeline(30, { channels: { basser: { active: () => true, intensity: () => 0.9 } } });
    const g = createGame(tl);
    g.player.hp = 10;
    g.enemies.push({
      id: 1,
      cls: 'basser',
      x: g.player.x + 5,
      y: g.player.y,
      radius: 24,
      hp: 64,
      maxHp: 64,
      ivx: 0,
      ivy: 0,
      vx: 0,
      vy: 0,
      age: 0,
      active: true,
      intensity: 0.9,
      attackCd: 0,
      contactCd: 0,
      hitFlash: 0,
      phase: 0,
      orbitDir: 1,
    });
    g.classCounts.basser = 1;
    stepGame(g, DT, NO_INPUT);
    expect(g.status).toBe('dead');
    expect(g.events.some((e) => e.type === 'lose')).toBe(true);
    const t = g.time;
    stepGame(g, DT, NO_INPUT);
    expect(g.time).toBe(t); // run parada

    const short = makeTimeline(0.4);
    const w = createGame(short);
    stepGame(w, 0.15, NO_INPUT);
    stepGame(w, 0.15, NO_INPUT);
    expect(w.status).toBe('playing');
    stepGame(w, 0.15, NO_INPUT);
    expect(w.status).toBe('won');
    expect(w.events.some((e) => e.type === 'win')).toBe(true);
  });

  it('é determinística com a mesma seed e muda com outra seed', () => {
    const pulse = (t: number) => (t % 0.5 < 0.05 ? 1 : 0);
    const tl = makeTimeline(14, {
      channels: {
        drummer: { active: () => true, intensity: () => 0.8, onset: pulse },
        basser: { active: () => true, intensity: () => 0.8, onset: pulse },
        guiter: { active: () => true, intensity: () => 0.8, onset: pulse },
        synth: { active: () => true, intensity: () => 0.7, onset: pulse },
        vox: { active: () => true, intensity: () => 0.6, onset: pulse },
      },
      energy: (t) => 0.5 + 0.3 * Math.sin(t),
    });
    const script = (tick: number): InputState => ({
      moveX: Math.cos(tick * 0.03),
      moveY: Math.sin(tick * 0.041),
      aimX: 600 + Math.cos(tick * 0.05) * 400,
      aimY: 360 + Math.sin(tick * 0.05) * 250,
      shoot: tick % 3 !== 0,
      dash: tick % 150 === 5,
    });
    const play = (seed: number) => {
      const g = createGame(tl, { seed });
      for (let i = 0; i < 480; i++) stepGame(g, DT, script(i));
      return snapshotGame(g);
    };
    const a = play(1234);
    const b = play(1234);
    const c = play(4321);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
