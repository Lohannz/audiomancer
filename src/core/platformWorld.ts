import { ENEMIES } from './enemies';
import { createRng, randRange } from './rng';
import type { ChannelId, Section, SectionLabel, Timeline } from './types';

/** Dimensões lógicas da tela do modo plataforma. */
export const VIEW_W = 1280;
export const VIEW_H = 720;
/** Altura da sala (a câmera só rola na horizontal). */
export const ROOM_H = 720;
/** Topo do chão padrão (pés do jogador quando no chão). */
export const GROUND_Y = 648;
/** Altura da plataforma do relicário (um pulo simples alcança). */
export const SHRINE_Y = 560;

export type AbilityId = 'dash' | 'doubleJump' | 'glide';

export interface AbilityDef {
  id: AbilityId;
  label: string;
  /** Canal/instrumento que inspirou o sigilo (define a cor e o tema). */
  channel: ChannelId;
  color: string;
  glyph: string;
  blurb: string;
  how: string;
}

/** Habilidades mostradas no HUD (a Investida já vem com o jogador; as outras são sigilos). */
export const ABILITY_ORDER: readonly AbilityId[] = ['dash', 'doubleJump', 'glide'];
/** Sigilos guardados nas salas 1 e 2 (abrem os portais dessas salas). */
export const RELIC_ORDER: readonly AbilityId[] = ['doubleJump', 'glide'];

export const ABILITIES: Record<AbilityId, AbilityDef> = {
  dash: {
    id: 'dash',
    label: 'Investida',
    channel: 'drummer',
    color: ENEMIES.drummer.color,
    glyph: '»',
    blurb: 'Avanço rápido e invulnerável: cruza vãos largos.',
    how: 'Shift',
  },
  doubleJump: {
    id: 'doubleJump',
    label: 'Salto Vocal',
    channel: 'vox',
    color: ENEMIES.vox.color,
    glyph: '^',
    blurb: 'Um segundo salto no ar.',
    how: 'Pular de novo no ar',
  },
  glide: {
    id: 'glide',
    label: 'Planar',
    channel: 'synth',
    color: ENEMIES.synth.color,
    glyph: '~',
    blurb: 'Segure o pulo caindo para planar devagar.',
    how: 'Segurar pulo no ar',
  },
};

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoomSpawn {
  x: number;
  y: number;
  /** Ponto no ar (para Synth/Vox) ou no chão/plataforma. */
  air: boolean;
}

export interface RoomDef {
  index: number;
  /** Trecho da música que embala a sala (segundos, absoluto na faixa). */
  start: number;
  end: number;
  label: SectionLabel;
  energy: number;
  mix: Record<ChannelId, number>;
  width: number;
  /** Chão (blocos sólidos, com vãos entre eles). */
  solids: Rect[];
  /** Plataformas atravessáveis por baixo. */
  platforms: Rect[];
  /** Vãos no chão (para desenhar e para a IA não cair). */
  gaps: Array<{ x0: number; x1: number }>;
  /** Sigilo guardado nesta sala (se houver). */
  relic: AbilityId | null;
  relicPos: { x: number; y: number } | null;
  /** Portal na saída direita: exige este sigilo para abrir. */
  gate: AbilityId | null;
  spawns: RoomSpawn[];
  /** Matiz base da sala (0..360) derivada do brilho espectral da seção. */
  hue: number;
}

export interface WorldDef {
  rooms: RoomDef[];
  seed: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function cloneSection(s: Section, start: number, end: number): Section {
  return {
    start,
    end,
    label: s.label,
    energy: s.energy,
    mix: { ...s.mix },
  };
}

/**
 * Seções viram salas. Músicas com poucas seções têm as seções mais longas
 * divididas ao meio até existirem pelo menos 3 salas (para caber a progressão
 * de sigilos). O teto natural da análise é 8 seções.
 */
export function sectionsToRooms(sections: Section[]): Section[] {
  let chunks = sections.map((s) => cloneSection(s, s.start, s.end));
  if (chunks.length === 0) return chunks;
  let guard = 0;
  while (chunks.length < 3 && guard++ < 6) {
    let longest = -1;
    let longestDur = 0;
    for (let i = 0; i < chunks.length; i++) {
      const dur = chunks[i]!.end - chunks[i]!.start;
      if (dur > longestDur) {
        longestDur = dur;
        longest = i;
      }
    }
    if (longest < 0 || longestDur < 8) break;
    const s = chunks[longest]!;
    const mid = (s.start + s.end) / 2;
    chunks.splice(longest, 1, cloneSection(s, s.start, mid), cloneSection(s, mid, s.end));
  }
  return chunks;
}

/** Qual sigilo mora em cada sala: salas 1 e 2 guardam Salto Vocal e Planar (a Investida é básica). */
export function relicForRoom(roomIndex: number): AbilityId | null {
  if (roomIndex < 1 || roomIndex > RELIC_ORDER.length) return null;
  return RELIC_ORDER[roomIndex - 1] ?? null;
}

/** Portal da saída direita: a sala k só abre com o sigilo que guarda (se guardar algum). */
export function gateForRoom(roomIndex: number): AbilityId | null {
  return relicForRoom(roomIndex);
}

function sectionHue(timeline: Timeline, start: number, end: number): number {
  const frames = timeline.frames;
  if (frames.length === 0) return 205;
  const f0 = clamp(Math.floor(start * timeline.fps), 0, frames.length - 1);
  const f1 = clamp(Math.ceil(end * timeline.fps), f0 + 1, frames.length);
  let sum = 0;
  let n = 0;
  const stepSize = Math.max(1, Math.floor((f1 - f0) / 24));
  for (let i = f0; i < f1; i += stepSize) {
    sum += frames[i]!.centroid;
    n++;
  }
  const avg = n > 0 ? sum / n : 0.5;
  return Math.round(205 + avg * 165);
}

function roomSeed(seed: number, index: number): number {
  return (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
}

function makeRoom(section: Section, index: number, hue: number, seed: number): RoomDef {
  const rng = createRng(roomSeed(seed, index));
  const duration = Math.max(0.5, section.end - section.start);
  const width = Math.round(clamp(1400 + duration * 65, 1400, 3200));
  const energy = clamp(section.energy, 0, 1);
  const label = section.label;

  // --- vãos no chão ---
  // Quanto mais adiante na música (e mais habilidades o jogador tem), mais
  // largos podem ser; os primeiros são sempre puláveis com um salto simples.
  const gapCount = clamp(Math.round(width / 700), 1, 4);
  const usableStart = 280;
  const usableEnd = width - 300;
  const slot = (usableEnd - usableStart) / gapCount;
  const gapMin = index <= 1 ? 60 : index === 2 ? 80 : 95;
  const gapMax = index <= 1 ? 100 : index === 2 ? 135 : 170;
  const gaps: Array<{ x0: number; x1: number }> = [];
  for (let i = 0; i < gapCount; i++) {
    const center = usableStart + slot * (i + 0.5) + randRange(rng, -slot * 0.22, slot * 0.22);
    const gw = Math.round(randRange(rng, gapMin, gapMax));
    gaps.push({ x0: Math.round(center - gw / 2), x1: Math.round(center + gw / 2) });
  }
  gaps.sort((a, b) => a.x0 - b.x0);

  // --- chão em segmentos ---
  const floorBottom = ROOM_H + 80;
  const solids: Rect[] = [];
  let cursor = 0;
  for (const g of gaps) {
    if (g.x0 > cursor) {
      solids.push({ x: cursor, y: GROUND_Y, w: g.x0 - cursor, h: floorBottom - GROUND_Y });
    }
    cursor = g.x1;
  }
  if (cursor < width) {
    solids.push({ x: cursor, y: GROUND_Y, w: width - cursor, h: floorBottom - GROUND_Y });
  }

  // --- sigilo e relicário ---
  const relic = relicForRoom(index);
  let relicPos: { x: number; y: number } | null = null;
  let shrineX = -1;
  const shrineY = SHRINE_Y;
  if (relic) {
    // Maior segmento de chão contínuo: o relicário fica sobre chão firme.
    let best = solids[0]!;
    for (const s of solids) if (s.w > best.w) best = s;
    const minX = Math.max(best.x + 90, 260);
    const maxX = Math.min(best.x + best.w - 90, width - 260);
    // Se o segmento for estreito, ancora perto do centro dele mesmo assim.
    shrineX = Math.round(maxX >= minX ? (minX + maxX) / 2 : best.x + best.w / 2);
    relicPos = { x: shrineX, y: shrineY - 30 };
  }

  // --- plataformas atravessáveis ---
  const platCount = clamp(Math.round(2 + energy * 3 + width / 1100), 2, 8);
  const levels = [540, 470, 400, 330, 260];
  const platforms: Rect[] = [];
  // Relicário: plataforma própria, mais baixa (um pulo simples alcança).
  if (relic) {
    platforms.push({ x: shrineX - 70, y: shrineY, w: 140, h: 14 });
  }
  let attempts = 0;
  while (platforms.length < platCount + (relic ? 1 : 0) && attempts++ < 80) {
    const w = Math.round(randRange(rng, 90, 180));
    const x = Math.round(randRange(rng, 50, Math.max(60, width - 170 - w)));
    const y = levels[Math.floor(rng() * levels.length)]!;
    if (relic && Math.abs(y - shrineY) < 60 && x + w > shrineX - 120 && x < shrineX + 120) continue;
    // não encostar em outra plataforma no mesmo nível
    if (platforms.some((p) => Math.abs(p.y - y) < 24 && x < p.x + p.w + 40 && x + w > p.x - 40)) continue;
    platforms.push({ x, y, w, h: 14 });
  }

  // --- pontos de spawn ---
  const spawns: RoomSpawn[] = [];
  for (const s of solids) {
    const first = s.x + 70;
    const last = s.x + s.w - 70;
    for (let x = first; x <= last; x += 190) {
      spawns.push({ x: Math.round(x), y: GROUND_Y, air: false });
    }
  }
  for (const p of platforms) {
    spawns.push({ x: Math.round(p.x + p.w / 2), y: p.y, air: false });
  }
  const airCount = clamp(Math.round(3 + energy * 2 + width / 1400), 3, 7);
  for (let i = 0; i < airCount; i++) {
    const x = Math.round(((i + 0.5) / airCount) * (width - 200) + 100 + randRange(rng, -50, 50));
    const y = Math.round(randRange(rng, 150, 430));
    spawns.push({ x: clamp(x, 60, width - 60), y, air: true });
  }

  return {
    index,
    start: section.start,
    end: section.end,
    label,
    energy,
    mix: { ...section.mix },
    width,
    solids,
    platforms,
    gaps,
    relic,
    relicPos,
    gate: gateForRoom(index),
    spawns,
    hue,
  };
}

/** Gera o mundo do modo plataforma a partir da timeline da música. Determinístico por seed. */
export function generateWorld(timeline: Timeline, seed = 0x5eed): WorldDef {
  const chunks = sectionsToRooms(timeline.sections);
  const rooms = chunks.map((s, i) => makeRoom(s, i, sectionHue(timeline, s.start, s.end), seed));
  return { rooms, seed };
}
