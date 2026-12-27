import { describe, expect, it } from 'vitest';
import {
  EMPTY_PLATFORM_INPUT,
  P_GLIDE_FALL,
  P_PIT_DAMAGE,
  createBossGame,
  createPlatformGame,
  currentRoom,
  gateBarrier,
  makeEnemy,
  setSandboxClass,
  snapshotPlatform,
  stepPlatform,
  type PlatformInput,
  type PlatformState,
} from '../src/core/platformSim';
import { signatureOf } from '../src/core/analysis';
import { GROUND_Y } from '../src/core/platformWorld';
import { CHANNEL_IDS, type ChannelId, type Frame, type SectionLabel, type Timeline } from '../src/core/types';

interface ChanCfg {
  active?: boolean;
  intensity?: number;
  onset?: number;
}

function makeTimeline(
  duration: number,
  opts: {
    channels?: Partial<Record<ChannelId, ChanCfg>>;
    sections?: Array<{ start: number; end: number; label?: SectionLabel; energy?: number; mix?: Partial<Record<ChannelId, number>> }>;
    energy?: number;
  } = {},
): Timeline {
  const fps = 30;
  const frames: Frame[] = [];
  const n = Math.floor(duration * fps) + 1;
  for (let i = 0; i < n; i++) {
    const intensity: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const onset: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const active: Record<ChannelId, boolean> = { drummer: false, basser: false, guiter: false, synth: false, vox: false, piano: false };
    for (const c of Object.keys(opts.channels ?? {}) as ChannelId[]) {
      const cfg = opts.channels![c]!;
      active[c] = cfg.active ?? false;
      intensity[c] = cfg.intensity ?? 0;
      onset[c] = cfg.onset ?? 0;
    }
    frames.push({ energy: opts.energy ?? 0.4, centroid: 0.4, intensity, onset, active });
  }
  const sections = (
    opts.sections ?? [
      { start: 0, end: duration * 0.5, label: 'pulso' as SectionLabel, energy: 0.4 },
      { start: duration * 0.5, end: duration, label: 'ataque' as SectionLabel, energy: 0.7 },
    ]
  ).map((s) => ({
    start: s.start,
    end: s.end,
    label: s.label ?? ('ataque' as SectionLabel),
    energy: s.energy ?? 0.6,
    mix: {
      drummer: 0.2,
      basser: 0.2,
      guiter: 0.2,
      synth: 0.2,
      vox: 0.2,
      piano: 0.2,
      ...s.mix,
    },
  }));
  return { fps, duration, frames, sections };
}

function quietTimeline(duration = 40): Timeline {
  return makeTimeline(duration, {
    channels: {},
    sections: [
      { start: 0, end: duration * 0.25, energy: 0.3, label: 'respiro' },
      { start: duration * 0.25, end: duration * 0.5, energy: 0.4, label: 'pulso' },
      { start: duration * 0.5, end: duration * 0.75, energy: 0.6, label: 'ataque' },
      { start: duration * 0.75, end: duration, energy: 0.8, label: 'climax' },
    ],
  });
}

const DT = 1 / 60;

function inp(over: Partial<PlatformInput> = {}): PlatformInput {
  return { ...EMPTY_PLATFORM_INPUT, ...over };
}

function run(state: PlatformState, steps: number, input: PlatformInput, musicTime = 0): void {
  for (let i = 0; i < steps; i++) stepPlatform(state, DT, input, musicTime);
}

function place(state: PlatformState, x: number, y = GROUND_Y): void {
  const p = state.player;
  p.x = x;
  p.y = y;
  p.vx = 0;
  p.vy = 0;
  p.onGround = y === GROUND_Y;
  p.dashT = 0;
  p.invuln = 0;
}

describe('platformSim — movimento', () => {
  it('anda, acelera e para (sem inimigos com canais calados)', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    expect(state.status).toBe('playing');
    expect(state.roomIndex).toBe(0);
    const x0 = state.player.x;
    run(state, 30, inp({ right: true }));
    expect(state.player.x).toBeGreaterThan(x0 + 80);
    expect(state.enemies.length).toBe(0); // nenhum canal ativo = nada nasce
    run(state, 45, inp());
    expect(Math.abs(state.player.vx)).toBeLessThan(1);
  });

  it('pula, sobe, atinge o ápice e pousa de volta no chão', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const p = state.player;
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    expect(p.vy).toBeLessThan(-600);
    let minY = p.y;
    let landed = false;
    for (let i = 0; i < 80; i++) {
      stepPlatform(state, DT, inp({ jumpHeld: true }), 0);
      minY = Math.min(minY, p.y);
      if (p.onGround) {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    expect(p.y).toBe(GROUND_Y);
    // altura do pulo ~ v²/2g = 123 px
    expect(GROUND_Y - minY).toBeGreaterThan(100);
    expect(GROUND_Y - minY).toBeLessThan(140);
  });

  it('salto variável: soltar cedo pula menos', () => {
    const low = createPlatformGame(quietTimeline(), { seed: 7 });
    stepPlatform(low, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    let lowMin = low.player.y;
    for (let i = 0; i < 50; i++) {
      stepPlatform(low, DT, inp({ jumpHeld: false }), 0);
      lowMin = Math.min(lowMin, low.player.y);
      if (low.player.onGround) break;
    }
    const high = createPlatformGame(quietTimeline(), { seed: 7 });
    stepPlatform(high, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    let highMin = high.player.y;
    for (let i = 0; i < 50; i++) {
      stepPlatform(high, DT, inp({ jumpHeld: true }), 0);
      highMin = Math.min(highMin, high.player.y);
      if (high.player.onGround) break;
    }
    expect(GROUND_Y - lowMin).toBeLessThan((GROUND_Y - highMin) * 0.75);
  });

  it('salto duplo só existe com o sigilo e funciona uma vez no ar', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const p = state.player;
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    run(state, 10, inp({ jumpHeld: true }));
    const vyBefore = p.vy;
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    expect(p.vy).toBeGreaterThan(vyBefore); // sem sigilo, nada muda
    state.abilities.doubleJump = true;
    p.airJumps = 1; // como se o sigilo tivesse sido pego antes de sair do chão
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    expect(p.vy).toBeLessThan(-600);
    const vyAfter = p.vy;
    run(state, 6, inp({ jumpHeld: true }));
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    expect(p.vy).toBeGreaterThan(vyAfter); // segundo salto já foi usado
  });

  it('investida funciona desde o início (habilidade básica), avança mais rápido e respeita recarga', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const p = state.player;
    expect(state.abilities.dash).toBe(true); // Shift funciona sem precisar de sigilo
    place(state, 200);
    run(state, 10, inp({ right: true, dashPressed: true }));
    // 0.166 s de investida a 820 px/s ≈ 136 px (vs ~40 px andando)
    expect(p.x - 200).toBeGreaterThan(110);
    expect(p.dashCd).toBeGreaterThan(0);
    // recarga: dashPressed de novo logo em seguida não dispara
    const xAfter = p.x;
    run(state, 1, inp({ right: true, dashPressed: true }));
    expect(p.dashT).toBe(0);
    expect(p.x - xAfter).toBeLessThan(10);
  });

  it('planar só funciona com o sigilo, caindo e segurando o pulo', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const p = state.player;
    place(state, 200, 150);
    run(state, 15, inp({ jumpHeld: true }));
    expect(p.vy).toBeGreaterThan(400); // sem sigilo cai normal
    state.abilities.glide = true;
    place(state, 200, 150);
    run(state, 15, inp({ jumpHeld: true }));
    expect(p.vy).toBeLessThanOrEqual(P_GLIDE_FALL + 1);
    expect(p.vy).toBeGreaterThan(0);
    expect(p.gliding).toBe(true);
    // soltar o pulo desliga o planar
    stepPlatform(state, DT, inp({ jumpHeld: false }), 0);
    expect(p.gliding).toBe(false);
    expect(p.vy).toBeGreaterThan(P_GLIDE_FALL + 5);
  });

  it('cair no vão tira vida e devolve ao último chão firme', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const p = state.player;
    const room = currentRoom(state);
    const gap = room.gaps[0]!;
    place(state, (gap.x0 + gap.x1) / 2, 400);
    p.safeX = 120;
    p.safeY = GROUND_Y;
    let pit = false;
    for (let i = 0; i < 120 && !pit; i++) {
      stepPlatform(state, DT, inp(), 0);
      if (state.events.some((e) => e.type === 'pit')) pit = true;
    }
    expect(pit).toBe(true);
    expect(p.hp).toBe(100 - P_PIT_DAMAGE);
    expect(p.x).toBe(120);
    expect(p.y).toBe(GROUND_Y);
  });
});

describe('platformSim — sigilos, portais e salas', () => {
  it('pega o sigilo da sala, abre o portal e atravessa para a próxima sala', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    // vai para a sala 1 (guarda o Salto Vocal; a Investida já é do jogador desde o início)
    const room1 = state.world.rooms[1]!;
    expect(room1.relic).toBe('doubleJump');
    expect(state.abilities.dash).toBe(true);
    expect(state.roomIndex).toBe(0);
    const p = state.player;
    // vai até a saída direita da sala 0 (sem portal) e entra na sala 1
    const room0 = state.world.rooms[0]!;
    expect(room0.gate).toBeNull();
    place(state, room0.width - 40);
    let entered = false;
    for (let i = 0; i < 40 && !entered; i++) {
      stepPlatform(state, DT, inp({ right: true }), 0);
      if (state.events.some((e) => e.type === 'room')) entered = true;
    }
    expect(entered).toBe(true);
    expect(state.roomIndex).toBe(1);
    expect(p.x).toBe(30); // entrou pela porta esquerda
    expect(state.abilities.doubleJump).toBe(false);

    // portal da sala 1 está trancado
    const barrier = gateBarrier(state);
    expect(barrier).not.toBeNull();
    place(state, barrier!.x - 40);
    run(state, 60, inp({ right: true }));
    expect(p.x).toBeLessThanOrEqual(barrier!.x - 13 + 0.01);
    expect(p.x).toBeGreaterThan(barrier!.x - 70);
    expect(state.roomIndex).toBe(1);

    // vai até o relicário (pula sob ele)
    const rp = room1.relicPos!;
    place(state, rp.x);
    stepPlatform(state, DT, inp({ jumpPressed: true, jumpHeld: true }), 0);
    let gotRelic = false;
    for (let i = 0; i < 50 && !gotRelic; i++) {
      stepPlatform(state, DT, inp({ jumpHeld: true }), 0);
      if (state.events.some((e) => e.type === 'relic')) gotRelic = true;
    }
    expect(gotRelic).toBe(true);
    expect(state.abilities.doubleJump).toBe(true);
    expect(state.stats.relics).toBe(1);
    expect(gateBarrier(state)).toBeNull();

    // agora atravessa o portal para a sala 2
    place(state, room1.width - 50);
    let changed = false;
    for (let i = 0; i < 60 && !changed; i++) {
      stepPlatform(state, DT, inp({ right: true }), 0);
      if (state.events.some((e) => e.type === 'room')) changed = true;
    }
    expect(changed).toBe(true);
    expect(state.roomIndex).toBe(2);
    expect(state.visited[2]).toBe(true);
    expect(state.stats.roomsVisited).toBe(3);
    // reaproveita: o portal da sala 1 continua aberto e dá para voltar
    place(state, 10);
    let back = false;
    for (let i = 0; i < 30 && !back; i++) {
      stepPlatform(state, DT, inp({ left: true }), 0);
      if (state.events.some((e) => e.type === 'room')) back = true;
    }
    expect(back).toBe(true);
    expect(state.roomIndex).toBe(1);
    expect(p.x).toBeCloseTo(room1.width - 30, 5);
  });

  it('última sala: sair pela direita vence (portal final exige o sigilo dela)', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 7 });
    const lastIndex = state.world.rooms.length - 1;
    const last = state.world.rooms[lastIndex]!;
    // caminho direto para a última sala (portas abertas artificialmente)
    state.roomIndex = lastIndex;
    state.visited = state.visited.map(() => true);
    state.enemies = [];
    state.player.x = last.width - 120;
    state.player.y = GROUND_Y;
    state.player.safeX = last.width - 500;
    state.nextSpawnIn = 999;
    if (last.gate) {
      let blocked = false;
      for (let i = 0; i < 60 && !blocked; i++) {
        stepPlatform(state, DT, inp({ right: true }), 0);
        if (state.events.some((e) => e.type === 'gate')) blocked = true;
      }
      expect(blocked).toBe(true);
      expect(state.status).toBe('playing');
      state.abilities[last.gate] = true;
    }
    let won = false;
    for (let i = 0; i < 90 && !won; i++) {
      stepPlatform(state, DT, inp({ right: true }), 0);
      if (state.status === 'won') won = true;
    }
    expect(won).toBe(true);
    expect(state.status).toBe('won');
    for (let i = 0; i < 10; i++) stepPlatform(state, DT, inp({ right: true }), 0);
    expect(state.status).toBe('won');
  });
});

describe('platformSim — inimigos guiados pelos canais', () => {
  const loud = (): Timeline =>
    makeTimeline(20, {
      channels: {
        basser: { active: true, intensity: 0.8 },
        guiter: { active: false, intensity: 0 },
        synth: { active: false, intensity: 0 },
        vox: { active: false, intensity: 0 },
        drummer: { active: false, intensity: 0 },
      },
      sections: [
        { start: 0, end: 20, label: 'ataque', energy: 0.6, mix: { basser: 0.9, drummer: 0.05, guiter: 0.05 } },
      ],
    });

  it('só nascem classes de canais ativos e elas congelam quando o canal cala', () => {
    const state = createPlatformGame(loud(), { seed: 11 });
    // anda para longe dos spawns próximos e espera nascer
    state.nextSpawnIn = 0.05;
    state.player.invuln = 999; // não morrer por contato durante o teste
    let spawned = false;
    for (let i = 0; i < 240 && !spawned; i++) {
      stepPlatform(state, DT, inp(), 1);
      if (state.events.some((e) => e.type === 'spawn')) spawned = true;
    }
    expect(spawned).toBe(true);
    expect(state.enemies.length).toBeGreaterThan(0);
    for (const e of state.enemies) {
      expect(['basser', 'drummer', 'guiter'].includes(e.cls)).toBe(true);
    }
    // deixa andar um pouco com o canal ativo
    const withBasser = state.enemies.find((e) => e.cls === 'basser');
    if (!withBasser) return;
    const x0 = withBasser.x;
    run(state, 30, inp(), 1);
    const moved = withBasser.x !== x0 || withBasser.y !== GROUND_Y;
    expect(moved || withBasser.active).toBe(true);
    expect(withBasser.active).toBe(true);
    // agora o canal está inativo (mesmo timeline ativo?) — cria timeline silencioso
    const silent = quietTimeline(20);
    state.timeline = silent;
    // congela: canais do timeline silencioso estão todos inativos
    stepPlatform(state, DT, inp(), 1);
    expect(withBasser.active).toBe(false);
    const fx = withBasser.x;
    const fyv = withBasser.y;
    const fvy = withBasser.vy;
    run(state, 30, inp(), 1);
    // basser no chão e sem impulso: completamente parado
    expect(withBasser.x).toBe(fx);
    expect(withBasser.y).toBe(fyv);
    expect(withBasser.vy).toBe(fvy);
  });

  it('espada do jogador acerta em arco, mata e pontua (e não acerta fora do arco)', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 11 });
    state.nextSpawnIn = 999;
    // inimigo parado (canal calado) ao alcance da espada, à direita do jogador
    const e = makeEnemy(state, 'vox', state.player.x + 62, GROUND_Y - 70);
    e.id = 900;
    state.enemies.push(e);
    state.classCounts.vox = 1;
    const aimX = e.x;
    const aimY = e.y - e.h / 2;
    // golpe mirando para o lado ERRADO: gasta o golpe, mas não fere
    stepPlatform(state, DT, inp({ shoot: true, aimX: state.player.x - 100, aimY: state.player.y - 21 }), 0);
    expect(state.events.some((ev) => ev.type === 'sword' && !ev.hit)).toBe(true);
    expect(e.hp).toBe(e.maxHp);
    // espera a recarga e golpeia na direção do inimigo: 24 de dano mata os 18 de vida do Vocal
    let killed = false;
    let swings = 0;
    for (let i = 0; i < 60 && !killed; i++) {
      stepPlatform(state, DT, inp({ shoot: true, aimX, aimY }), 0);
      for (const ev of state.events) {
        if (ev.type === 'sword') swings++;
        if (ev.type === 'kill') killed = true;
      }
    }
    expect(killed).toBe(true);
    expect(swings).toBe(1);
    expect(state.enemies.length).toBe(0);
    expect(state.stats.kills).toBe(1);
    expect(state.stats.killsByClass.vox).toBe(1);
    expect(state.stats.score).toBeGreaterThan(0);
    expect(state.stats.shotsFired).toBe(2);
    expect(state.stats.hits).toBe(1);
  });

  it('espada corta projéteis inimigos no arco (e o que está atrás passa)', () => {
    const state = createPlatformGame(quietTimeline(), { seed: 13 });
    state.nextSpawnIn = 999;
    const p = state.player;
    state.bullets.push({ x: p.x + 46, y: p.y - 24, vx: 0, vy: 0, radius: 6, life: 2, damage: 9, friendly: false, cls: 'synth', kind: 'note' });
    state.bullets.push({ x: p.x - 46, y: p.y - 24, vx: 0, vy: 0, radius: 6, life: 2, damage: 9, friendly: false, cls: 'synth', kind: 'note' });
    stepPlatform(state, DT, inp({ shoot: true, aimX: p.x + 100, aimY: p.y - 24 }), 0);
    const left = state.bullets.filter((b) => !b.friendly);
    expect(left.length).toBe(1);
    expect(left[0]!.x).toBeLessThan(p.x);
    expect(state.player.hp).toBe(100);
  });

  it('inimigo ativo encostando no jogador causa dano com i-frames', () => {
    const state = createPlatformGame(loud(), { seed: 3 });
    state.nextSpawnIn = 999;
    addBasser(state, state.player.x + 32, GROUND_Y);
    const hp0 = state.player.hp;
    stepPlatform(state, DT, inp(), 1);
    const hp1 = state.player.hp;
    expect(hp1).toBeLessThan(hp0);
    // nos quadros seguintes, invulnerável: não toma outro dano imediato
    run(state, 5, inp(), 1);
    expect(state.player.hp).toBe(hp1);
    expect(state.player.invuln).toBeGreaterThan(0);
  });

  it('determinismo: mesma seed + mesmos inputs = mesmo snapshot', () => {
    const script: PlatformInput[] = [];
    for (let i = 0; i < 600; i++) {
      const t = i * DT;
      script.push(
        inp({
          right: true,
          left: i % 170 > 140,
          jumpPressed: i % 55 === 0,
          jumpHeld: i % 55 < 20,
          shoot: i % 9 < 4,
          aimX: 600 + Math.sin(t * 2) * 200,
          aimY: 400,
        }),
      );
    }
    const timeline = loud();
    const a = createPlatformGame(timeline, { seed: 42 });
    const b = createPlatformGame(timeline, { seed: 42 });
    a.player.hp = 1e9;
    b.player.hp = 1e9;
    for (let i = 0; i < script.length; i++) {
      stepPlatform(a, DT, script[i]!, 1);
      stepPlatform(b, DT, script[i]!, 1);
    }
    expect(snapshotPlatform(a)).toBe(snapshotPlatform(b));
  });
});

function addBasser(state: PlatformState, x: number, y: number): void {
  state.enemies.push(Object.assign(makeEnemy(state, 'basser', x, y), { id: 950, facing: -1 }));
  state.classCounts.basser++;
}

// ---------- movesets rítmicos ----------

/** Timeline com batidas (onsets) regulares a cada `period` s, só nos canais dados. */
function beatTimeline(
  duration: number,
  period: number,
  channels: Partial<Record<ChannelId, { intensity?: number; active?: boolean }>> = { guiter: {} },
): Timeline {
  const fps = 30;
  const frames: Frame[] = [];
  const n = Math.floor(duration * fps) + 1;
  const beatFrames = new Set<number>();
  for (let t = period; t < duration - 1e-6; t += period) beatFrames.add(Math.round(t * fps));
  for (let i = 0; i < n; i++) {
    const intensity: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const onset: Record<ChannelId, number> = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
    const active: Record<ChannelId, boolean> = { drummer: false, basser: false, guiter: false, synth: false, vox: false, piano: false };
    for (const c of CHANNEL_IDS) {
      const cfg = channels[c];
      if (!cfg) continue;
      active[c] = cfg.active ?? true;
      intensity[c] = cfg.intensity ?? 0.7;
      onset[c] = beatFrames.has(i) ? 0.7 : 0;
    }
    frames.push({ energy: 0.5, centroid: 0.4, intensity, onset, active });
  }
  return {
    fps,
    duration,
    frames,
    sections: [
      {
        start: 0,
        end: duration,
        label: 'ataque',
        energy: 0.6,
        mix: { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.2, piano: 0.2 },
      },
    ],
  };
}

/** Sala 0 com um único inimigo da classe, longe do jogador e sem spawns. */
function soloEnemy(state: PlatformState, cls: ChannelId, dx = 280): ReturnType<typeof makeEnemy> {
  state.nextSpawnIn = 999;
  state.player.invuln = 999;
  const fly = cls === 'synth' || cls === 'vox';
  const e = makeEnemy(state, cls, state.player.x + dx, fly ? GROUND_Y - 120 : GROUND_Y);
  state.enemies = [e];
  state.classCounts = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
  state.classCounts[cls] = 1;
  return e;
}

/** Avança a simulação com a música andando (mesmo dt fixo do app). */
function runWithMusic(
  state: PlatformState,
  t0: number,
  seconds: number,
  onStep?: (t: number, s: PlatformState) => void,
): number {
  const steps = Math.round(seconds / DT);
  let t = t0;
  for (let i = 0; i < steps; i++) {
    t += DT;
    stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    onStep?.(t, state);
  }
  return t;
}

describe('platformSim — movesets rítmicos', () => {
  it('guiter: slash, slash, finisher e leapSlash, cada golpe disparado numa batida do canal', () => {
    const tl = beatTimeline(8, 0.5, { guiter: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'guiter', 260);
    const slashes: Array<{ t: number; finisher: boolean }> = [];
    const windups: Array<{ move: string; dur: number }> = [];
    let wasWindup = false;
    let maxCharge = 0;
    let sawChord = false;
    let minY = e.y;
    // 4,4 s: o riff tem um respiro antes do leapSlash, então o 4º golpe cai na batida de 4,0 s
    runWithMusic(state, 0, 4.4, (t, s) => {
      for (const ev of s.events) if (ev.type === 'slash') slashes.push({ t, finisher: ev.finisher });
      if (e.act === 'windup' && !wasWindup && e.move) windups.push({ move: e.move, dur: e.actDur });
      if (e.act === 'windup') maxCharge = Math.max(maxCharge, e.charge);
      wasWindup = e.act === 'windup';
      minY = Math.min(minY, e.y);
      if (s.bullets.some((b) => !b.friendly && b.kind === 'chord')) sawChord = true;
    });
    expect(windups.map((w) => w.move)).toEqual(['slash', 'slash', 'finisher', 'leapSlash']);
    // o telegrafo dura pelo menos a antecedência do golpe e carrega até perto de 1
    expect(windups.every((w) => w.dur >= 0.28)).toBe(true);
    expect(maxCharge).toBeGreaterThan(0.9);
    expect(slashes.length).toBeGreaterThanOrEqual(4);
    expect(slashes.slice(0, 3).map((s) => s.finisher)).toEqual([false, false, true]);
    for (const sh of slashes.slice(0, 4)) {
      const beatIdx = Math.round(sh.t / 0.5);
      expect(Math.abs(sh.t - beatIdx * 0.5)).toBeLessThanOrEqual(2 * DT);
    }
    expect(sawChord).toBe(true);
    // o leapSlash tira o Guiter do chão
    expect(minY).toBeLessThan(GROUND_Y - 40);
  });

  it('basser: híbrido chão/voo — orbe mirado, onda, decolagem, rajada aérea e slam com onda de choque', () => {
    const tl = beatTimeline(10, 0.5, { basser: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'basser', 320);
    const moves: string[] = [];
    let wasWindup = false;
    let pulsed = false;
    let flew = false;
    let minY = e.y;
    let slams = 0;
    let sawShock = false;
    let maxOrbs = 0;
    let aimed = false;
    runWithMusic(state, 0, 6.0, (_t, s) => {
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
      if (e.flying) flew = true;
      minY = Math.min(minY, e.y);
      for (const ev of s.events) if (ev.type === 'slam' && ev.cls === 'basser') slams++;
      if (s.shocks.some((sh) => sh.cls === 'basser')) sawShock = true;
      if (e.beatPulse > 0.9) pulsed = true;
      const orbs = s.bullets.filter((b) => !b.friendly && b.cls === 'basser' && b.kind === 'bass');
      maxOrbs = Math.max(maxOrbs, orbs.length);
      if (!aimed && orbs[0]) {
        const o = orbs[0];
        const ax = s.player.x - o.x;
        const ay = s.player.y - 21 - o.y;
        const dot = (ax * o.vx + ay * o.vy) / (Math.hypot(ax, ay) * Math.hypot(o.vx, o.vy) || 1);
        aimed = dot > 0.95;
      }
    });
    expect(moves.slice(0, 5)).toEqual(['bassShot', 'wave', 'takeoff', 'airVolley', 'bassSlam']);
    expect(moves[5]).toBe('bassShot'); // voltou ao chão e recomeça o ciclo
    // orbes são projéteis reais, mirados e em quantidade na rajada aérea
    expect(aimed).toBe(true);
    expect(maxOrbs).toBeGreaterThanOrEqual(2);
    // decolou, voou pra cima e desceu com slam
    expect(flew).toBe(true);
    expect(minY).toBeLessThan(GROUND_Y - 60);
    expect(slams).toBe(1);
    expect(sawShock).toBe(true);
    expect(e.flying).toBe(false);
    expect(e.grounded).toBe(true);
    expect(pulsed).toBe(true);
    expect(e.beatSeq).toBeGreaterThanOrEqual(10);
  });

  it('drummer: hop, hop, slamJump com onda de choque e roll (investida rasteira)', () => {
    const tl = beatTimeline(8, 0.5, { drummer: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'drummer', 240);
    const moves: string[] = [];
    let wasWindup = false;
    let minVy = 0;
    let slams = 0;
    let sawShock = false;
    let maxVx = 0;
    let rolled = false;
    runWithMusic(state, 0, 3.8, (_t, s) => {
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
      minVy = Math.min(minVy, e.vy);
      maxVx = Math.max(maxVx, Math.abs(e.vx));
      if (e.rushT > 0) rolled = true;
      for (const ev of s.events) if (ev.type === 'slam') slams++;
      if (s.shocks.length > 0) sawShock = true;
    });
    expect(moves).toEqual(['hop', 'hop', 'slamJump', 'roll']);
    expect(minVy).toBeLessThan(-600);
    expect(slams).toBe(1);
    expect(sawShock).toBe(true);
    expect(rolled).toBe(true);
    expect(maxVx).toBeGreaterThan(400);
    expect(e.grounded).toBe(true);
  });

  it('synth: três notas miradas, leque de acorde e fly-by rasante', () => {
    const tl = beatTimeline(8, 0.5, { synth: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'synth', 300);
    e.y = GROUND_Y - 170;
    const moves: string[] = [];
    let wasWindup = false;
    let volleys = 0;
    let maxSynthBullets = 0;
    let maxSpeed = 0;
    let sawRush = false;
    runWithMusic(state, 0, 3.8, (_t, s) => {
      for (const ev of s.events) {
        if (ev.type === 'enemyShoot' && ev.cls === 'synth') volleys++;
        if (ev.type === 'rush' && ev.cls === 'synth') sawRush = true;
      }
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
      maxSpeed = Math.max(maxSpeed, Math.hypot(e.vx, e.vy));
      maxSynthBullets = Math.max(maxSynthBullets, s.bullets.filter((b) => !b.friendly && b.cls === 'synth').length);
    });
    expect(moves.slice(0, 5)).toEqual(['note', 'note', 'note', 'chordFan', 'flyBy']);
    expect(volleys).toBe(4);
    expect(maxSynthBullets).toBeGreaterThanOrEqual(5);
    expect(sawRush).toBe(true);
    expect(maxSpeed).toBeGreaterThan(400);
    expect(e.flying).toBe(true);
  });

  it('vocal (vox): bote, bote, vibrato e swoop em curva; como assinatura da música é elite e solta 5 notas', () => {
    const tl = beatTimeline(8, 0.5, { vox: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'vox', 300);
    e.y = GROUND_Y - 160;
    e.x = state.player.x + 300;
    const moves: string[] = [];
    let wasWindup = false;
    let maxSpeed = 0;
    let vibratoVolleys = 0;
    let maxVibrato = 0;
    runWithMusic(state, 0, 2.7, (_t, s) => {
      for (const ev of s.events) {
        if (ev.type === 'enemyShoot' && ev.cls === 'vox') vibratoVolleys++;
      }
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
      maxSpeed = Math.max(maxSpeed, Math.hypot(e.vx, e.vy));
      maxVibrato = Math.max(maxVibrato, s.bullets.filter((b) => !b.friendly && b.kind === 'vibrato').length);
    });
    expect(moves).toEqual(['dive', 'dive', 'vibrato', 'swoop']);
    expect(maxSpeed).toBeGreaterThan(400);
    expect(vibratoVolleys).toBe(1);
    // canal vocal presente em toda a música => classe assinatura: mais forte e leque maior
    expect(state.signature).toBe('vox');
    expect(state.vocalSignature).toBe(true);
    expect(e.elite).toBe(true);
    expect(e.maxHp).toBeGreaterThan(18);
    expect(maxVibrato).toBe(5);
  });

  it('canal ativo sem batidas não dispara golpe; canal calado no meio do windup congela e retoma depois', () => {
    // guiter ativo, mas sem nenhum onset: anda, porém não executa golpe
    const noBeat = makeTimeline(8, {
      channels: { guiter: { active: true, intensity: 0.7 } },
      sections: [{ start: 0, end: 8, label: 'ataque', energy: 0.6, mix: { guiter: 0.9 } }],
    });
    const s1 = createPlatformGame(noBeat, { seed: 5 });
    const e1 = soloEnemy(s1, 'guiter', 300);
    let fired1 = false;
    runWithMusic(s1, 0, 2.0, (_t, s) => {
      if (s.events.some((ev) => ev.type === 'slash')) fired1 = true;
    });
    expect(fired1).toBe(false);
    expect(e1.act).toBe('idle');
    expect(e1.beatSeq).toBe(0);
    expect(e1.moveSeq).toBe(0);

    // batidas a cada 1 s: windup começa por volta de 0.6 s para o golpe sair em 1.0 s
    const tl = beatTimeline(8, 1.0, { guiter: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'guiter', 300);
    let t = 0;
    const quiet = quietTimeline(8);
    // avança até entrar em windup
    let entered = false;
    for (let i = 0; i < 120 && !entered; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (e.act === 'windup') entered = true;
    }
    expect(entered).toBe(true);
    const actT0 = e.actT;
    expect(actT0).toBeGreaterThan(0.1);
    // canal cala: troca para uma timeline silenciosa
    state.timeline = quiet;
    let firedWhileSilent = false;
    for (let i = 0; i < 40; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (state.events.some((ev) => ev.type === 'slash')) firedWhileSilent = true;
    }
    expect(firedWhileSilent).toBe(false);
    expect(e.act).toBe('windup');
    expect(e.actT).toBeCloseTo(actT0, 6);
    expect(e.active).toBe(false);
    // canal volta: o windup retoma de onde parou e o golpe sai
    state.timeline = tl;
    let firedAfter = false;
    for (let i = 0; i < 60 && !firedAfter; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (state.events.some((ev) => ev.type === 'slash')) firedAfter = true;
    }
    expect(firedAfter).toBe(true);
  });

  it('classe assinatura: a mais característica da música vira elite (mais forte e maior)', () => {
    const tl = beatTimeline(8, 0.5, { guiter: { intensity: 0.7 } });
    const sig = signatureOf(tl);
    expect(sig.vocal).toBe(false);
    expect(sig.cls).toBe('guiter');
    const state = createPlatformGame(tl, { seed: 5 });
    expect(state.signature).toBe('guiter');
    expect(state.vocalSignature).toBe(false);
    const elite = makeEnemy(state, 'guiter', 300, GROUND_Y);
    expect(elite.elite).toBe(true);
    expect(elite.maxHp).toBeGreaterThan(26);
    expect(elite.w).toBeGreaterThan(30);
    const normal = makeEnemy(state, 'basser', 300, GROUND_Y);
    expect(normal.elite).toBe(false);
    expect(normal.maxHp).toBe(64);
    expect(normal.w).toBe(46);
    // com canais silenciosos o inimigo comum não vira elite
    const quiet = createPlatformGame(quietTimeline(8), { seed: 5 });
    const plain = makeEnemy(quiet, 'guiter', 300, GROUND_Y);
    expect(plain.elite).toBe(false);
  });

  it('determinismo com movesets: mesma seed + mesmos inputs = mesmo snapshot', () => {
    const tl = beatTimeline(
      12,
      0.4,
      { guiter: { intensity: 0.7 }, basser: { intensity: 0.7 }, drummer: { intensity: 0.7 }, synth: { intensity: 0.7 }, vox: { intensity: 0.7 } },
    );
    const a = createPlatformGame(tl, { seed: 77 });
    const b = createPlatformGame(tl, { seed: 77 });
    a.player.hp = 1e9;
    b.player.hp = 1e9;
    let t = 0;
    for (let i = 0; i < 600; i++) {
      t += DT;
      const input = inp({ right: i % 200 < 90, left: i % 200 > 130, jumpPressed: i % 64 === 0, jumpHeld: i % 64 < 24, shoot: i % 10 < 5, aimX: 500, aimY: 400 });
      stepPlatform(a, DT, input, t);
      stepPlatform(b, DT, input, t);
    }
    expect(a.enemies.length).toBeGreaterThan(0);
    expect(snapshotPlatform(a)).toBe(snapshotPlatform(b));
  });
});

describe('platformSim — modo teste (laboratório)', () => {
  it('jogador invulnerável, todos os sigilos, sem portais e com uma classe por vez', () => {
    const tl = beatTimeline(10, 0.5, { basser: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5, sandbox: true });
    expect(state.sandbox).toBe(true);
    expect(state.abilities).toEqual({ dash: true, doubleJump: true, glide: true });
    setSandboxClass(state, 'basser');
    expect(state.enemies.length).toBe(1);
    expect(state.enemies[0]!.cls).toBe('basser');
    // cola no inimigo e deixa o moveset inteiro rodar: a vida não pode cair
    state.player.hp = 5;
    state.player.invuln = 0;
    let t = 0;
    for (let i = 0; i < 360; i++) {
      t += DT;
      const e = state.enemies[0];
      if (e) {
        e.x = state.player.x + 20;
        e.y = state.player.y - 10;
      }
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    }
    expect(state.player.hp).toBe(5);
    expect(state.status).toBe('playing');
    // troca de classe: some tudo e nasce só a escolhida
    setSandboxClass(state, 'vox');
    expect(state.enemies.map((e) => e.cls)).toEqual(['vox']);
    setSandboxClass(state, null);
    expect(state.enemies.length).toBe(0);
  });

  it('não atravessa portal, não morre no vão e repõe a classe escolhida quando ela morre', () => {
    const state = createPlatformGame(quietTimeline(8), { seed: 5, sandbox: true });
    const room = currentRoom(state);
    state.player.x = room.width - 90;
    state.player.y = GROUND_Y;
    state.player.vx = 0;
    for (let i = 0; i < 90; i++) stepPlatform(state, DT, inp({ right: true }), 0);
    expect(state.roomIndex).toBe(0);
    expect(state.status).toBe('playing');
    expect(state.player.x).toBeLessThanOrEqual(room.width - 70 + 1e-6);
    // cai no vão: volta ao último chão firme sem perder vida
    state.player.hp = 100;
    state.player.invuln = 0;
    state.player.y = 900;
    state.player.vy = 500;
    state.player.safeX = 90;
    state.player.safeY = GROUND_Y;
    stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, 0);
    expect(state.player.hp).toBe(100);
    expect(state.player.y).toBe(GROUND_Y);
    expect(state.status).toBe('playing');
    // inimigo morre e a classe escolhida é reposta
    setSandboxClass(state, 'guiter');
    expect(state.enemies.length).toBe(1);
    state.enemies[0]!.hp = 0;
    for (let i = 0; i < 120 && state.enemies.length === 0; i++) {
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, 0);
    }
    for (let i = 0; i < 120 && state.enemies.length === 0; i++) {
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, 0);
    }
    expect(state.enemies.length).toBe(1);
    expect(state.enemies[0]!.cls).toBe('guiter');
  });
});

describe('platformSim — laboratório com canal calado', () => {
  it('a classe escolhida age mesmo com o canal calado (metrônomo de 0,5 s) e não toma dano', () => {
    const state = createPlatformGame(quietTimeline(8), { seed: 5, sandbox: true });
    setSandboxClass(state, 'basser');
    const e = state.enemies[0]!;
    const moves: string[] = [];
    let wasWindup = false;
    let t = 0;
    for (let i = 0; i < 300; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
    }
    expect(moves.slice(0, 5)).toEqual(['bassShot', 'wave', 'takeoff', 'airVolley', 'bassSlam']);
    expect(e.flying).toBe(false);
    expect(state.player.hp).toBe(100);
    expect(state.status).toBe('playing');
  });
});

describe('platformSim — classe Piano (stem de IA)', () => {
  it('piano: staccato, glissando (troca de lado), staccato e arpejo; assinatura vira elite com mais notas', () => {
    const tl = beatTimeline(8, 0.5, { piano: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'piano', 260);
    const moves: string[] = [];
    let wasWindup = false;
    let maxSpeed = 0;
    let rushed = false;
    let volleys = 0;
    let maxNotes = 0;
    let minY = e.y;
    runWithMusic(state, 0, 4.8, (_t, s) => {
      if (e.act === 'windup' && !wasWindup && e.move) moves.push(e.move);
      wasWindup = e.act === 'windup';
      maxSpeed = Math.max(maxSpeed, Math.abs(e.vx));
      minY = Math.min(minY, e.y);
      if (e.rushT > 0) rushed = true;
      for (const ev of s.events) if (ev.type === 'enemyShoot' && ev.cls === 'piano') volleys++;
      maxNotes = Math.max(maxNotes, s.bullets.filter((b) => !b.friendly && b.cls === 'piano').length);
    });
    expect(moves.slice(0, 4)).toEqual(['staccato', 'glissando', 'staccato', 'arpeggio']);
    // o ciclo recomeça depois do respiro: com o jogador já um pouco afastado, volta ao staccato
    expect(moves[4]).toBe('staccato');
    expect(state.signature).toBe('piano');
    expect(e.elite).toBe(true);
    expect(e.flying).toBe(false);
    expect(e.grounded).toBe(true);
    expect(minY).toBeGreaterThan(600); // fica no chão (glissando é rasteiro)
    expect(rushed).toBe(true);
    expect(maxSpeed).toBeGreaterThan(450);
    // staccato, staccato, arpejo (+ o staccato que recomeça o ciclo depois do respiro)
    expect(volleys).toBeGreaterThanOrEqual(3);
    // na classe assinatura o staccato solta 2 notas e o arpejo 7
    expect(maxNotes).toBeGreaterThanOrEqual(7);
  });

  it('sandboxMetronome=false (stems de IA): a classe não age com o canal calado', () => {
    const state = createPlatformGame(quietTimeline(8), { seed: 5, sandbox: true, sandboxMetronome: false });
    setSandboxClass(state, 'piano');
    const e = state.enemies[0]!;
    let windups = 0;
    let t = 0;
    for (let i = 0; i < 240; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (e.act === 'windup') windups++;
    }
    expect(windups).toBe(0);
    expect(e.beatSeq).toBe(0);
    expect(e.active).toBe(false);
    expect(e.x).toBe(e.homeX);
    // com o metrônomo forçado (modo por bandas) o mesmo cenário faz o Piano agir
    const forced = createPlatformGame(quietTimeline(8), { seed: 5, sandbox: true });
    setSandboxClass(forced, 'piano');
    const e2 = forced.enemies[0]!;
    let moves = 0;
    let was = false;
    let tt = 0;
    for (let i = 0; i < 240; i++) {
      tt += DT;
      stepPlatform(forced, DT, EMPTY_PLATFORM_INPUT, tt);
      if (e2.act === 'windup' && !was) moves++;
      was = e2.act === 'windup';
    }
    expect(moves).toBeGreaterThanOrEqual(2);
  });
});

describe('platformSim — IA (regras e caminho)', () => {
  it('arpejo do Piano é uma escada: as notas saem em sequência (fila pendente), não todas juntas', () => {
    const tl = beatTimeline(10, 0.5, { piano: { intensity: 0.7 } });
    const state = createPlatformGame(tl, { seed: 5 });
    soloEnemy(state, 'piano', 300);
    let t = 0;
    const step = () => {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    };
    let fired = false;
    for (let i = 0; i < 360 && !fired; i++) {
      step();
      if (state.pending.length > 0) fired = true;
    }
    expect(fired).toBe(true);
    const launchedNow = () => state.bullets.filter((b) => !b.friendly && b.cls === 'piano').length;
    // no instante do disparo só a primeira nota saiu; o resto está agendado
    expect(launchedNow()).toBe(1);
    expect(state.pending.length).toBe(6);
    // ~0,5 s depois todas as 7 notas (elite) já saíram
    for (let i = 0; i < 30; i++) step();
    expect(state.pending.length).toBe(0);
    expect(launchedNow()).toBeGreaterThanOrEqual(7);
  });

  it('o caminho é diferente por classe: Synth foge (kite), Guiter mantém distância de espada', () => {
    // Synth: com o jogador colado, a distância aumenta (retreat do kite)
    const tlS = beatTimeline(4, 0.5, { synth: { intensity: 0.8 } });
    const sS = createPlatformGame(tlS, { seed: 5 });
    const synth = soloEnemy(sS, 'synth', 40);
    synth.y = GROUND_Y - 120;
    synth.x = sS.player.x + 40;
    let t = 0;
    let far = 0;
    let samples = 0;
    for (let i = 0; i < 240; i++) {
      t += DT;
      stepPlatform(sS, DT, EMPTY_PLATFORM_INPUT, t);
      if (t > 1.5) {
        const d = Math.hypot(synth.x - sS.player.x, synth.y - 20 - (sS.player.y - 21));
        if (d > 140) far++;
        samples++;
      }
    }
    // na maior parte do tempo o Synth mantém distância (órbita + recuo); não gruda no jogador
    expect(far / samples).toBeGreaterThan(0.6);

    // Guiter: começa longe e mantém a banda de footsies (não cola no jogador)
    const tlG = beatTimeline(4, 0.5, { guiter: { intensity: 0.8 } });
    const sG = createPlatformGame(tlG, { seed: 5 });
    const guiter = soloEnemy(sG, 'guiter', 420);
    let tt = 0;
    for (let i = 0; i < 180; i++) {
      tt += DT;
      stepPlatform(sG, DT, EMPTY_PLATFORM_INPUT, tt);
    }
    const gap = Math.abs(guiter.x - sG.player.x);
    expect(gap).toBeLessThan(260);
    expect(gap).toBeGreaterThan(80);
  });
});

describe('platformSim — IA lê a batida (força do onset)', () => {
  it('o finisher do Guiter (golpe pesado) espera e sai numa batida FORTE', () => {
    const tl = beatTimeline(8, 0.5, { guiter: { intensity: 0.7 } });
    // alterna batidas: k ímpar = forte (0.9), k par = fraca (0.32)
    let k = 0;
    for (const f of tl.frames) {
      if (f.onset.guiter > 0.24) {
        k++;
        f.onset.guiter = k % 2 === 1 ? 0.9 : 0.32;
      }
    }
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'guiter', 260);
    const moves: string[] = [];
    const finishers: number[] = [];
    let wasWindup = false;
    let finisherWhy = '';
    runWithMusic(state, 0, 4.5, (t, s) => {
      if (e.act === 'windup' && !wasWindup && e.move) {
        moves.push(e.move);
        if (e.move === 'finisher') finisherWhy = e.intentWhy;
      }
      wasWindup = e.act === 'windup';
      for (const ev of s.events) if (ev.type === 'slash' && ev.finisher) finishers.push(t);
    });
    expect(moves.slice(0, 3)).toEqual(['slash', 'slash', 'finisher']);
    expect(finishers.length).toBe(1);
    const beatIdx = Math.round(finishers[0]! / 0.5);
    expect(beatIdx % 2).toBe(1); // batida forte
    const frame = tl.frames[Math.round(finishers[0]! * tl.fps)]!;
    expect(frame.onset.guiter).toBeGreaterThanOrEqual(0.5);
    expect(finisherWhy).toBe('frase');
  });
});

describe('platformSim — noção de ambiente (vãos)', () => {
  it('classes de chão não caem em vãos nem se jogam para fora atacando o outro lado', () => {
    const findGap = (state: PlatformState) => {
      const room = currentRoom(state);
      const floors = room.solids.filter((s) => Math.abs(s.y - GROUND_Y) < 1).sort((a, b) => a.x - b.x);
      for (let i = 0; i + 1 < floors.length; i++) {
        const left = floors[i]!;
        const right = floors[i + 1]!;
        const gapStart = left.x + left.w;
        const gapEnd = right.x;
        if (gapEnd - gapStart >= 50 && left.w >= 140 && right.w >= 140) {
          return { left, right, gapStart, gapEnd };
        }
      }
      return null;
    };

    for (const cls of ['drummer', 'guiter', 'piano', 'basser'] as ChannelId[]) {
      const tl = beatTimeline(12, 0.5, { [cls]: { intensity: 0.7 } });
      let state: PlatformState | null = null;
      let gap: ReturnType<typeof findGap> = null;
      for (let seed = 1; seed <= 40 && !gap; seed++) {
        state = createPlatformGame(tl, { seed });
        gap = findGap(state);
      }
      expect(gap, `nenhum vão encontrado para ${cls}`).not.toBeNull();
      if (!gap || !state) continue;

      state.nextSpawnIn = 999;
      state.player.invuln = 999;
      // jogador no piso da DIREITA; inimigo no piso da ESQUERDA, perto da beirada do vão
      const px = gap.right.x + 70;
      const p = state.player;
      p.x = px;
      p.y = GROUND_Y;
      p.vx = 0;
      p.vy = 0;
      p.onGround = true;
      p.safeX = px;
      p.safeY = GROUND_Y;
      const ex = gap.left.x + gap.left.w - 55;
      const e = makeEnemy(state, cls, ex, GROUND_Y);
      state.enemies = [e];
      state.classCounts = { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 };
      state.classCounts[cls] = 1;

      let t = 0;
      let windups = 0;
      let wasWindup = false;
      let maxFeetY = GROUND_Y;
      for (let i = 0; i < 420; i++) {
        t += DT;
        stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
        maxFeetY = Math.max(maxFeetY, e.y);
        if (e.act === 'windup' && !wasWindup) windups++;
        wasWindup = e.act === 'windup';
      }
      // nunca afundou no vão (pés nunca abaixo do chão) e continua vivo atacando
      expect(maxFeetY, `${cls} afundou no vão (maxFeetY=${maxFeetY.toFixed(1)})`).toBeLessThanOrEqual(GROUND_Y + 2);
      expect(e.hp, `${cls} morreu no cenário do vão`).toBeGreaterThan(0);
      expect(windups, `${cls} deveria atacar mesmo com o vão no meio`).toBeGreaterThan(0);
    }
  });
});

describe('platformSim — sensação de música (respiro e groove)', () => {
  it('groove: o inimigo alterna andar e parar no ritmo da batida (não é um foguete contínuo)', () => {
    const tl = beatTimeline(12, 0.5, { guiter: { intensity: 0.8 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'guiter', 230); // no mesmo piso do jogador, dentro da banda de footsies
    let t = 0;
    let prevX = e.x;
    let idleMoved = 0;
    let idleStill = 0;
    for (let i = 0; i < 420; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      const dx = Math.abs(e.x - prevX);
      prevX = e.x;
      if (e.act !== 'windup' && e.grounded) {
        if (dx > 0.02) idleMoved++;
        else idleStill++;
      }
    }
    // existem passos andando e passos parados fora do telegrafo (o pulso do groove)
    expect(idleMoved).toBeGreaterThan(15);
    expect(idleStill).toBeGreaterThan(15);
  });

  it('respiro: a frase tem uma pausa entre ataques (sem golpe durante o respiro)', () => {
    const tl = beatTimeline(12, 0.5, { guiter: { intensity: 0.8 } });
    const state = createPlatformGame(tl, { seed: 5 });
    const e = soloEnemy(state, 'guiter', 240);
    let t = 0;
    let respiroSteps = 0;
    let attacksDuringRespiro = 0;
    let respiros = 0;
    let wasRespiro = false;
    for (let i = 0; i < 480; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      const isRespiro = e.act === 'recover' && e.intent === 'respiro';
      if (isRespiro) {
        respiroSteps++;
        if (e.move) attacksDuringRespiro++;
        if (!wasRespiro) respiros++;
      }
      wasRespiro = isRespiro;
    }
    expect(respiros).toBeGreaterThanOrEqual(1);
    expect(respiroSteps).toBeGreaterThan(5);
    expect(attacksDuringRespiro).toBe(0);
  });
});

describe('platformSim — modo BOSS (A Música)', () => {
  it('arena única: sem inimigos comuns, kit completo, vida do chefe proporcional à música e jogador preso à tela', () => {
    const tl = beatTimeline(20, 0.5, { drummer: { intensity: 0.7 } });
    const state = createBossGame(tl, { seed: 5 });
    const b = state.boss!;
    expect(b).toBeDefined();
    expect(state.world.rooms.length).toBe(1);
    expect(currentRoom(state).gaps.length).toBe(0);
    expect(state.abilities).toEqual({ dash: true, doubleJump: true, glide: true });
    expect(b.maxHp).toBe(700); // 20 s * 14 = 280 → clamp mínimo de 700
    expect(b.hp).toBe(b.maxHp);
    // música longa escala a vida do chefe
    const longState = createBossGame(beatTimeline(100, 0.5, { drummer: { intensity: 0.7 } }), { seed: 5 });
    expect(longState.boss!.maxHp).toBe(100 * 14);
    let t = 0;
    for (let i = 0; i < 180; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    }
    expect(state.enemies.length).toBe(0); // sem spawner comum
    state.player.invuln = 999;
    for (let i = 0; i < 300; i++) {
      t += DT;
      stepPlatform(state, DT, inp({ right: true }), t);
    }
    expect(state.roomIndex).toBe(0);
    expect(state.player.x).toBeLessThanOrEqual(currentRoom(state).width - 24 + 1e-6);
    expect(state.events.some((e) => e.type === 'room')).toBe(false);
  });

  it('cada instrumento ataca nas batidas do próprio canal; canal calado não atira', () => {
    const tl = beatTimeline(12, 0.5, { drummer: { intensity: 0.8 }, guiter: { intensity: 0.8 } });
    const state = createBossGame(tl, { seed: 5 });
    state.player.invuln = 999;
    let t = 0;
    let sawDrummer = false;
    let sawGuiter = false;
    let others = false;
    for (let i = 0; i < 240; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      for (const b of state.bullets) {
        if (b.cls === 'drummer') sawDrummer = true;
        else if (b.cls === 'guiter') sawGuiter = true;
        else others = true;
      }
    }
    expect(sawDrummer).toBe(true); // ondas rasteiras
    expect(sawGuiter).toBe(true); // crescentes horizontais
    expect(others).toBe(false);
    // música em silêncio: o chefe não atira
    const quiet = createBossGame(quietTimeline(12), { seed: 5 });
    quiet.player.invuln = 999;
    let tt = 0;
    for (let i = 0; i < 180; i++) {
      tt += DT;
      stepPlatform(quiet, DT, EMPTY_PLATFORM_INPUT, tt);
    }
    expect(quiet.bullets.length).toBe(0);
  });

  it('espada fere o chefe; zerar a vida derrota o chefe (won + bossDown)', () => {
    const tl = beatTimeline(10, 0.5, { synth: { intensity: 0.7 } });
    const state = createBossGame(tl, { seed: 5 });
    const b = state.boss!;
    const p = state.player;
    b.hp = 30;
    b.maxHp = 30;
    b.invuln = 0;
    p.invuln = 999;
    let t = 0;
    t += DT;
    stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t); // o chefe assume a posição do vai-e-vem
    p.x = b.x;
    p.y = GROUND_Y;
    p.vx = 0;
    p.vy = 0;
    p.onGround = true;
    let down = false;
    let hits = 0;
    for (let i = 0; i < 60 && state.status === 'playing'; i++) {
      t += DT;
      stepPlatform(state, DT, inp({ shoot: true, aimX: b.x, aimY: b.y - 40 }), t);
      for (const ev of state.events) {
        if (ev.type === 'bossHit') hits++;
        if (ev.type === 'bossDown') down = true;
      }
    }
    expect(down).toBe(true);
    expect(state.status).toBe('won');
    expect(b.hp).toBe(0);
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(state.stats.score).toBeGreaterThan(0);
  });

  it('ataques do chefe ferem o jogador (e zerar a vida = derrota)', () => {
    const tl = beatTimeline(12, 0.5, { guiter: { intensity: 0.8 } });
    const state = createBossGame(tl, { seed: 5 });
    const p = state.player;
    p.hp = 8;
    p.invuln = 0;
    p.x = 80;
    p.y = GROUND_Y;
    p.safeX = 80;
    p.safeY = GROUND_Y;
    let t = 0;
    for (let i = 0; i < 240 && state.status === 'playing'; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    }
    expect(state.status).toBe('dead');
    expect(state.stats.damageTaken).toBeGreaterThan(0);
  });

  it('fases = seções da música: trocar de seção dá transição (invulnerável, limpa tiros) e depois volta a atacar', () => {
    const tl = beatTimeline(12, 0.5, { drummer: { intensity: 0.8 } });
    const mix = { drummer: 0.3, basser: 0.14, guiter: 0.14, synth: 0.14, vox: 0.14, piano: 0.14 };
    tl.sections = [
      { start: 0, end: 2, label: 'respiro', energy: 0.3, mix },
      { start: 2, end: 12, label: 'climax', energy: 0.95, mix },
    ];
    const state = createBossGame(tl, { seed: 5 });
    state.player.invuln = 999;
    const b = state.boss!;
    let t = 0;
    for (let i = 0; i < 90; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    }
    expect(b.phaseIndex).toBe(0);
    expect(state.bullets.length).toBeGreaterThan(0);
    let sawTransition = false;
    for (let i = 0; i < 60; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (b.invuln > 0 && state.bullets.length === 0) sawTransition = true;
    }
    expect(b.phaseIndex).toBe(1);
    expect(sawTransition).toBe(true);
    for (let i = 0; i < 90; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
    }
    expect(state.bullets.length).toBeGreaterThan(0);
  });
});

describe('platformSim — modo BOSS: ataques guiados pelo sinal de cada canal', () => {
  it('cada batida do canal vira UM ataque (sem cooldown) e a força segue o alto/baixo do canal', () => {
    const tl = beatTimeline(6, 0.5, { synth: { intensity: 0.9 } });
    // alterna as batidas: k ímpar = canal ALTO (0.95), k par = canal BAIXO (0.08)
    let k = 0;
    for (const f of tl.frames) {
      if (f.onset.synth > 0.24) {
        k++;
        f.intensity.synth = k % 2 === 1 ? 0.95 : 0.08;
      }
    }
    const state = createBossGame(tl, { seed: 5 });
    state.player.invuln = 999;
    const shots: Array<{ count: number; speed: number }> = [];
    let t = 0;
    for (let i = 0; i < 330; i++) {
      t += DT;
      stepPlatform(state, DT, EMPTY_PLATFORM_INPUT, t);
      if (state.events.some((ev) => ev.type === 'enemyShoot' && ev.cls === 'synth')) {
        const fresh = state.bullets.filter((b) => b.cls === 'synth' && b.life > 4.9);
        shots.push({ count: fresh.length, speed: fresh.length ? Math.hypot(fresh[0]!.vx, fresh[0]!.vy) : 0 });
      }
    }
    // batidas a cada 0,5 s em 5,5 s = 11 batidas → ~11 ataques (nenhuma batida pulada por cooldown)
    expect(shots.length).toBeGreaterThanOrEqual(10);
    // batida ALTA solta mais notas e mais rápidas que a batida BAIXA
    expect(shots[0]!.count).toBeGreaterThan(shots[1]!.count);
    expect(shots[0]!.speed).toBeGreaterThan(shots[1]!.speed);
    expect(shots[0]!.count).toBe(4); // 1 + round(0.95 * 3)
    expect(shots[1]!.count).toBe(1); // 1 + round(0.08 * 3)
  });

  it('o corpo do chefe segue a energia da música: alto = mais alto e agitado, baixo = mais baixo e lento', () => {
    const quietTl = beatTimeline(6, 0.5, { synth: { intensity: 0.2 } });
    for (const f of quietTl.frames) f.energy = 0.08;
    const loudTl = beatTimeline(6, 0.5, { synth: { intensity: 0.9 } });
    for (const f of loudTl.frames) f.energy = 0.95;
    const quiet = createBossGame(quietTl, { seed: 5 });
    const loud = createBossGame(loudTl, { seed: 5 });
    quiet.player.invuln = 999;
    loud.player.invuln = 999;
    let t = 0;
    const qXs: number[] = [];
    const lXs: number[] = [];
    for (let i = 0; i < 60; i++) {
      t += DT;
      stepPlatform(quiet, DT, EMPTY_PLATFORM_INPUT, t);
      stepPlatform(loud, DT, EMPTY_PLATFORM_INPUT, t);
      if (i > 20) {
        qXs.push(quiet.boss!.x);
        lXs.push(loud.boss!.x);
      }
    }
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(loud.boss!.y).toBeLessThan(quiet.boss!.y);
    expect(spread(lXs)).toBeGreaterThan(spread(qXs));
  });
});
