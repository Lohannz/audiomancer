import { describe, expect, it } from 'vitest';
import { analyzeAudio } from '../src/core/analysis';
import { createDemoTrack } from '../src/core/demo-track';
import {
  ABILITY_ORDER,
  GROUND_Y,
  ROOM_H,
  gateForRoom,
  generateWorld,
  relicForRoom,
  sectionsToRooms,
} from '../src/core/platformWorld';
import type { Frame, Section, Timeline } from '../src/core/types';

function makeTimeline(sections: Array<{ start: number; end: number; energy?: number; label?: Section['label'] }>): Timeline {
  const duration = sections[sections.length - 1]!.end;
  const fps = 10;
  const frames: Frame[] = [];
  for (let i = 0; i <= duration * fps; i++) {
    const t = i / fps;
    const sec = sections.find((s) => t >= s.start && t < s.end) ?? sections[sections.length - 1]!;
    frames.push({
      energy: sec.energy ?? 0.5,
      centroid: 0.5,
      intensity: { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 },
      onset: { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 },
      active: { drummer: false, basser: false, guiter: false, synth: false, vox: false, piano: false },
    });
  }
  return {
    fps,
    duration,
    frames,
    sections: sections.map((s) => ({
      start: s.start,
      end: s.end,
      label: s.label ?? 'ataque',
      energy: s.energy ?? 0.5,
      mix: { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.2, piano: 0.2 },
    })),
  };
}

describe('platformWorld', () => {
  it('demo: uma sala por seção, sigilos nas salas 1-2 e portais correspondentes', () => {
    const timeline = analyzeAudio(createDemoTrack(), 32000);
    const world = generateWorld(timeline, 0x5eed);
    expect(world.rooms.length).toBe(timeline.sections.length);
    expect(world.rooms.length).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < world.rooms.length; i++) {
      const r = world.rooms[i]!;
      expect(r.index).toBe(i);
      expect(r.width).toBeGreaterThanOrEqual(1400);
      expect(r.width).toBeLessThanOrEqual(3200);
      expect(r.solids.length).toBeGreaterThan(0);
      // portas: chão firme nas duas pontas
      expect(r.solids[0]!.x).toBe(0);
      const last = r.solids[r.solids.length - 1]!;
      expect(last.x + last.w).toBe(r.width);
      // vãos dentro da área jogável e sem encostar nas portas
      for (const g of r.gaps) {
        expect(g.x0).toBeGreaterThan(100);
        expect(g.x1).toBeLessThan(r.width - 150);
        expect(g.x1).toBeGreaterThan(g.x0 + 40);
      }
      // nenhum vão sob o relicário
      if (r.relicPos) {
        for (const g of r.gaps) {
          expect(r.relicPos.x < g.x0 || r.relicPos.x > g.x1).toBe(true);
        }
        // e o relicário tem uma plataforma própria logo abaixo
        const shrine = r.platforms.find((p) => p.y === 560 && r.relicPos!.x >= p.x && r.relicPos!.x <= p.x + p.w);
        expect(shrine).toBeDefined();
      }
      expect(r.spawns.some((s) => s.air)).toBe(true);
      expect(r.spawns.some((s) => !s.air)).toBe(true);
    }
    expect(world.rooms[0]!.relic).toBeNull();
    expect(world.rooms[0]!.gate).toBeNull();
    expect(world.rooms[1]!.relic).toBe('doubleJump');
    expect(world.rooms[1]!.gate).toBe('doubleJump');
    expect(world.rooms[2]!.relic).toBe('glide');
    expect(world.rooms[2]!.gate).toBe('glide');
    for (let i = 3; i < world.rooms.length; i++) {
      expect(world.rooms[i]!.relic).toBeNull();
      expect(world.rooms[i]!.gate).toBeNull();
    }
    for (const r of world.rooms) {
      expect(r.gate).toBe(gateForRoom(r.index));
      expect(r.relic).toBe(relicForRoom(r.index));
    }
  });

  it('é determinístico por seed e muda com outra seed', () => {
    const timeline = analyzeAudio(createDemoTrack(), 32000);
    const a = generateWorld(timeline, 123);
    const b = generateWorld(timeline, 123);
    const c = generateWorld(timeline, 456);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
  });

  it('música de uma seção longa é dividida em 3 salas; seção curta vira 1 sala', () => {
    const long = sectionsToRooms(
      makeTimeline([{ start: 0, end: 45 }]).sections,
    );
    expect(long.length).toBe(3);
    expect(long[0]!.start).toBe(0);
    expect(long[2]!.end).toBe(45);
    for (let i = 0; i < long.length; i++) {
      expect(long[i]!.start).toBeCloseTo(i === 0 ? 0 : long[i - 1]!.end, 6);
    }
    const short = sectionsToRooms(makeTimeline([{ start: 0, end: 3 }]).sections);
    expect(short.length).toBe(1);

    const worldShort = generateWorld(makeTimeline([{ start: 0, end: 3 }]), 7);
    expect(worldShort.rooms.length).toBe(1);
    expect(worldShort.rooms[0]!.relic).toBeNull();
    expect(worldShort.rooms[0]!.gate).toBeNull();

    const worldLong = generateWorld(makeTimeline([{ start: 0, end: 45 }]), 7);
    expect(worldLong.rooms.length).toBe(3);
    // sala 0 aberta; 1 guarda Salto Vocal e abre com ele; 2 guarda Planar (portal final)
    expect(worldLong.rooms.map((r) => r.relic)).toEqual([null, 'doubleJump', 'glide']);
    expect(worldLong.rooms.map((r) => r.gate)).toEqual([null, 'doubleJump', 'glide']);
  });

  it('salas de demonstração respeitam o chão em GROUND_Y', () => {
    const timeline = makeTimeline([
      { start: 0, end: 10, energy: 0.2, label: 'respiro' },
      { start: 10, end: 20, energy: 0.9, label: 'climax' },
    ]);
    const world = generateWorld(timeline, 99);
    expect(world.rooms.length).toBe(3); // 2 seções → a mais longa é dividida
    const energies = new Set(world.rooms.map((r) => r.energy));
    expect(energies.has(0.2)).toBe(true);
    expect(energies.has(0.9)).toBe(true);
    for (const r of world.rooms) {
      for (const s of r.solids) {
        expect(s.y).toBe(GROUND_Y);
        expect(s.y + s.h).toBeGreaterThanOrEqual(ROOM_H);
      }
      for (const p of r.platforms) {
        expect(p.y).toBeLessThan(GROUND_Y);
        expect(p.y).toBeGreaterThan(120);
      }
      // mais energia → mais plataformas (em média, mesma largura ~)
      expect(r.gaps.length).toBeGreaterThanOrEqual(1);
    }
    expect(ABILITY_ORDER.length).toBe(3);
  });
});
