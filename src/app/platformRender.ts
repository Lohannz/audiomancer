import { frameAt, sectionAt } from '../core/analysis';
import { BOSS_MOTION, bossMotionModeLabel } from '../core/bossMotion';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { MOVESET } from '../core/movesetConfig';
import {
  ABILITIES,
  GROUND_Y,
  ROOM_H,
  SHRINE_Y,
  VIEW_W,
  type AbilityId,
  type RoomDef,
} from '../core/platformWorld';
import type { SectionLabel } from '../core/types';
import {
  P_SWORD_ANIM,
  P_SWORD_ARC,
  P_SWORD_RANGE,
  basserSlamTargetX,
  currentRoom,
  isGateLocked,
  slamJumpTargetX,
  type PEnemy,
  type PlatformEvent,
  type PlatformState,
} from '../core/platformSim';
import { CHANNEL_IDS } from '../core/types';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  drag: number;
  gravity: number;
}

interface Ring {
  x: number;
  y: number;
  r0: number;
  r1: number;
  life: number;
  maxLife: number;
  color: string;
  width: number;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  size: number;
}

const PLAYER_COLOR = '#8dffbf';
const MOVE_LABEL: Record<NonNullable<PEnemy['move']>, string> = {
  hop: 'HOP',
  roll: 'ROLL!',
  slamJump: 'SLAM!',
  bassShot: 'BASS SHOT',
  wave: 'WAVE',
  takeoff: 'TAKEOFF!',
  airVolley: 'VOLLEY',
  bassSlam: 'BASS SLAM!',
  slash: 'SLASH',
  risingSlash: 'RISING',
  leapSlash: 'LEAP!',
  finisher: 'FINISHER!',
  note: 'NOTE',
  chordFan: 'CHORD FAN!',
  flyBy: 'FLY-BY!',
  dive: 'DIVE!',
  vibrato: 'VIBRATO!',
  swoop: 'SWOOP!',
  staccato: 'STACCATO',
  glissando: 'GLISS!',
  arpeggio: 'ARPEGGIO!',
};

const BIG_MOVES = new Set<NonNullable<PEnemy['move']>>([
  'slamJump',
  'bassSlam',
  'finisher',
  'chordFan',
  'takeoff',
  'leapSlash',
  'flyBy',
  'swoop',
  'roll',
  'airVolley',
  'arpeggio',
  'glissando',
]);
const SECTION_LABEL: Record<SectionLabel, string> = {
  respiro: 'RESPIRO',
  pulso: 'PULSO',
  ataque: 'ATAQUE',
  climax: 'CLÍMAX',
};

function rgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function fmtShort(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export class PlatformRenderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private cssW = 0;
  private cssH = 0;
  private cameraX = 0;
  private lastRoom = -1;
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private texts: FloatText[] = [];
  private shake = 0;
  private hurtFlash = 0;
  private relicFlash = 0;
  private relicColor = PLAYER_COLOR;
  private banner: { title: string; sub: string; color: string; t: number } | null = null;
  private animT = 0;
  private walkPhase = 0;
  private randomSeed = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D indisponível');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private rand(): number {
    this.randomSeed = (this.randomSeed * 1664525 + 1013904223) >>> 0;
    return this.randomSeed / 4294967296;
  }

  resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.dpr = dpr;
    this.cssW = w;
    this.cssH = h;
    this.canvas.width = Math.max(1, Math.floor(w * dpr));
    this.canvas.height = Math.max(1, Math.floor(h * dpr));
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.scale = Math.min(w / VIEW_W, h / 720);
    this.offsetX = (w - VIEW_W * this.scale) / 2;
    this.offsetY = (h - 720 * this.scale) / 2;
  }

  screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.offsetX) / this.scale + this.cameraX,
      y: (clientY - rect.top - this.offsetY) / this.scale,
    };
  }

  reset(): void {
    this.particles = [];
    this.rings = [];
    this.texts = [];
    this.shake = 0;
    this.hurtFlash = 0;
    this.relicFlash = 0;
    this.banner = null;
    this.cameraX = 0;
    this.lastRoom = -1;
    this.walkPhase = 0;
  }

  // ---------- eventos → efeitos ----------

  handleEvents(events: PlatformEvent[], state: PlatformState): void {
    for (const ev of events) {
      if (ev.type === 'shoot') {
        this.spawnParticles(ev.x + Math.cos(ev.angle) * 22, ev.y + Math.sin(ev.angle) * 22, 2, PLAYER_COLOR, 70, 0.13, 1.8, 0);
      } else if (ev.type === 'sword') {
        // golpe de espada: brilho na ponta do arco; faíscas se acertou algo
        const tipX = ev.x + Math.cos(ev.angle) * 46;
        const tipY = ev.y + Math.sin(ev.angle) * 46;
        this.rings.push({
          x: tipX,
          y: tipY,
          r0: 8,
          r1: ev.hit ? 34 : 22,
          life: ev.hit ? 0.18 : 0.13,
          maxLife: ev.hit ? 0.18 : 0.13,
          color: ev.hit ? '#ffffff' : PLAYER_COLOR,
          width: ev.hit ? 2.6 : 1.8,
        });
        if (ev.hit) {
          const hx = ev.x + Math.cos(ev.angle) * (P_SWORD_RANGE * 0.72);
          const hy = ev.y + Math.sin(ev.angle) * (P_SWORD_RANGE * 0.72);
          this.spawnParticles(hx, hy, 7, '#eafff3', 220, 0.24, 2.4, 140);
        }
      } else if (ev.type === 'bossHit') {
        // espada acertou o CHEFE: faíscas, anel, número de dano e tremor leve
        this.spawnParticles(ev.x, ev.y, 8, '#eafff3', 240, 0.3, 2.6, 120);
        this.rings.push({ x: ev.x, y: ev.y, r0: 10, r1: 42, life: 0.2, maxLife: 0.2, color: '#ffe6a8', width: 2.6 });
        this.texts.push({ x: ev.x, y: ev.y - 18, text: `-${ev.damage}`, color: '#ffe6a8', life: 0.6, maxLife: 0.6, size: 15 });
        this.shake = Math.max(this.shake, 4);
      } else if (ev.type === 'bossDown') {
        // chefe derrotado: explosão colorida com as cores dos 6 instrumentos
        this.shake = Math.max(this.shake, 16);
        for (let k = 0; k < 4; k++) {
          const life = 0.6 + k * 0.12;
          this.rings.push({
            x: ev.x,
            y: ev.y,
            r0: 20 + k * 14,
            r1: 180 + k * 50,
            life,
            maxLife: life,
            color: k % 2 === 0 ? '#ffe6a8' : '#ffffff',
            width: 4 - k * 0.5,
          });
        }
        for (let k = 0; k < ENEMY_ORDER.length; k++) {
          const c = ENEMIES[ENEMY_ORDER[k]!]!.color;
          this.spawnParticles(ev.x + (this.rand() - 0.5) * 80, ev.y + (this.rand() - 0.5) * 60, 10, c, 320, 0.8, 3.4, 160);
        }
      } else if (ev.type === 'hit') {
        const c = ENEMIES[ev.cls].color;
        this.spawnParticles(ev.x, ev.y, 5, c, 150, 0.3, 2.4, 0);
        this.rings.push({ x: ev.x, y: ev.y, r0: 4, r1: 18, life: 0.15, maxLife: 0.15, color: c, width: 2 });
      } else if (ev.type === 'kill') {
        const c = ENEMIES[ev.cls].color;
        this.spawnParticles(ev.x, ev.y, 16, c, 280, 0.55, 3.2, 240);
        this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 56, life: 0.32, maxLife: 0.32, color: c, width: 3 });
        this.texts.push({ x: ev.x, y: ev.y - 14, text: `+${ev.gain}`, color: c, life: 0.85, maxLife: 0.85, size: 17 });
        this.shake = Math.max(this.shake, 2.4);
      } else if (ev.type === 'hurt') {
        this.hurtFlash = 0.6;
        this.shake = Math.max(this.shake, 11);
        this.spawnParticles(ev.x, ev.y, 8, '#ff6b81', 200, 0.35, 3, 140);
        this.texts.push({ x: ev.x, y: ev.y - 26, text: `-${ev.amount}`, color: '#ff8093', life: 0.7, maxLife: 0.7, size: 16 });
      } else if (ev.type === 'dash') {
        this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 40, life: 0.22, maxLife: 0.22, color: PLAYER_COLOR, width: 2.5 });
        this.spawnParticles(ev.x, ev.y, 6, PLAYER_COLOR, 120, 0.25, 2.4, 0);
      } else if (ev.type === 'stomp') {
        // quicou no chefe: anel no ponto do quique
        this.rings.push({ x: ev.x, y: ev.y, r0: 10, r1: 46, life: 0.2, maxLife: 0.2, color: ABILITIES.doubleJump.color, width: 2.8 });
        this.spawnParticles(ev.x, ev.y, 10, '#ffe6a8', 190, 0.3, 2.4, 140);
        this.shake = Math.max(this.shake, 4);
      } else if (ev.type === 'blast') {
        // rajada carregada (C): clarão no cano, de onde saem os projéteis em leque
        this.shake = Math.max(this.shake, 7);
        this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: ev.radius, life: 0.22, maxLife: 0.22, color: '#ffe6a8', width: 4 });
        this.rings.push({ x: ev.x, y: ev.y, r0: 4, r1: ev.radius * 0.7, life: 0.16, maxLife: 0.16, color: '#ffffff', width: 2.6 });
        this.spawnParticles(ev.x, ev.y, 16, '#ffb347', 320, 0.45, 3, 80);
        this.spawnParticles(ev.x, ev.y, 8, '#fff3d6', 220, 0.32, 2.4, 20);
      } else if (ev.type === 'blastBurst') {
        // projétil da rajada estourando na lateral (parede/sólido/limite da sala)
        this.shake = Math.max(this.shake, 9);
        this.rings.push({ x: ev.x, y: ev.y, r0: 10, r1: ev.radius, life: 0.3, maxLife: 0.3, color: '#ffe6a8', width: 4.6 });
        this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: ev.radius * 0.7, life: 0.2, maxLife: 0.2, color: '#ffffff', width: 2.8 });
        this.rings.push({ x: ev.x, y: ev.y, r0: 4, r1: ev.radius * 1.35, life: 0.38, maxLife: 0.38, color: rgba('#ff9f43', 0.7), width: 2.2 });
        this.spawnParticles(ev.x, ev.y, 14, '#ffb347', 320, 0.5, 3, 120);
        this.spawnParticles(ev.x, ev.y, 8, '#fff3d6', 230, 0.38, 2.6, 40);
        if (ev.hit) {
          this.spawnParticles(ev.x, ev.y, 8, '#ffffff', 260, 0.34, 2.6, 80);
        }
      } else if (ev.type === 'jump') {
        if (ev.double) {
          this.rings.push({ x: ev.x, y: ev.y - 10, r0: 6, r1: 28, life: 0.24, maxLife: 0.24, color: ABILITIES.doubleJump.color, width: 2.5 });
          this.spawnParticles(ev.x, ev.y - 6, 6, ABILITIES.doubleJump.color, 130, 0.3, 2.4, 60);
        } else {
          this.rings.push({ x: ev.x, y: ev.y, r0: 16, r1: 4, life: 0.18, maxLife: 0.18, color: rgba(PLAYER_COLOR, 0.9), width: 2 });
          this.spawnParticles(ev.x, ev.y - 2, 3, '#c9ffe4', 80, 0.2, 2, 0);
        }
      } else if (ev.type === 'land') {
        this.spawnParticles(ev.x, ev.y - 2, 6, '#c9ffe4', 110, 0.24, 2, 60);
        this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: 26, life: 0.16, maxLife: 0.16, color: rgba(PLAYER_COLOR, 0.6), width: 1.6 });
      } else if (ev.type === 'pit') {
        this.hurtFlash = Math.max(this.hurtFlash, 0.45);
        this.shake = Math.max(this.shake, 7);
        this.rings.push({ x: ev.x, y: ev.y - 20, r0: 8, r1: 54, life: 0.3, maxLife: 0.3, color: '#ff6b81', width: 2.5 });
      } else if (ev.type === 'enemyShoot') {
        const c = ENEMIES[ev.cls].color;
        this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: 22, life: 0.18, maxLife: 0.18, color: c, width: 2 });
      } else if (ev.type === 'slam') {
        const c = ENEMIES[ev.cls].color;
        this.shake = Math.max(this.shake, 9);
        this.rings.push({ x: ev.x, y: ev.y - 6, r0: 14, r1: ev.radius * 0.85, life: 0.4, maxLife: 0.4, color: c, width: 4 });
        this.rings.push({ x: ev.x, y: ev.y - 4, r0: 8, r1: 40, life: 0.24, maxLife: 0.24, color: '#ffffff', width: 2 });
        // poeira subindo dos dois lados
        this.spawnParticles(ev.x - 16, ev.y - 2, 6, '#ffe6a8', 170, 0.4, 2.8, 220);
        this.spawnParticles(ev.x + 16, ev.y - 2, 6, '#ffe6a8', 170, 0.4, 2.8, 220);
      } else if (ev.type === 'bossStrike') {
        const c = ENEMIES[ev.cls].color;
        if (ev.kind === 'lane') {
          // corte horizontal atravessando a arena
          this.shake = Math.max(this.shake, 7);
          this.rings.push({ x: ev.x, y: ev.y, r0: 18, r1: 120, life: 0.22, maxLife: 0.22, color: c, width: 3 });
          this.spawnParticles(ev.x, ev.y, 14, c, 320, 0.3, 2.8, 0);
        } else if (ev.kind === 'orb') {
          // orbe de vibrato nascendo da boca
          this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: 26, life: 0.2, maxLife: 0.2, color: c, width: 2.4 });
          this.spawnParticles(ev.x, ev.y, 8, c, 160, 0.3, 2.4, 0);
          this.shake = Math.max(this.shake, 2.5);
        } else {
          // coluna de grave / coluna do acorde
          this.shake = Math.max(this.shake, 8);
          this.rings.push({ x: ev.x, y: GROUND_Y - 4, r0: 10, r1: 90, life: 0.24, maxLife: 0.24, color: c, width: 3 });
          this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 34, life: 0.2, maxLife: 0.2, color: '#ffffff', width: 2 });
          this.spawnParticles(ev.x, GROUND_Y - 4, 12, c, 220, 0.4, 2.8, 240);
        }
      } else if (ev.type === 'takeoff') {
        const c = ENEMIES[ev.cls].color;
        this.shake = Math.max(this.shake, 4);
        this.rings.push({ x: ev.x, y: ev.y - 4, r0: 14, r1: 54, life: 0.26, maxLife: 0.26, color: c, width: 2.6 });
        this.spawnParticles(ev.x, ev.y - 4, 12, c, 190, 0.4, 2.6, 260);
      } else if (ev.type === 'rush') {
        const c = ENEMIES[ev.cls].color;
        this.rings.push({ x: ev.x, y: ev.y, r0: 10, r1: 36, life: 0.18, maxLife: 0.18, color: c, width: 2 });
        this.spawnParticles(ev.x, ev.y, 8, c, 170, 0.28, 2.4, 0);
      } else if (ev.type === 'slash') {
        const c = ENEMIES[ev.cls].color;
        const n = ev.finisher ? 14 : 6;
        this.rings.push({
          x: ev.x,
          y: ev.y,
          r0: ev.finisher ? 14 : 8,
          r1: ev.finisher ? 46 : 24,
          life: ev.finisher ? 0.24 : 0.14,
          maxLife: ev.finisher ? 0.24 : 0.14,
          color: ev.finisher ? '#ffffff' : c,
          width: ev.finisher ? 3 : 2,
        });
        for (let k = 0; k < n; k++) {
          const a = (ev.dir >= 0 ? 0 : Math.PI) + (this.rand() - 0.5) * 1.5;
          const sp = (ev.finisher ? 300 : 180) * (0.5 + this.rand() * 0.7);
          this.particles.push({
            x: ev.x,
            y: ev.y,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp,
            life: 0.22 + this.rand() * 0.12,
            maxLife: 0.34,
            size: 2 + this.rand() * 2,
            color: this.rand() < 0.35 ? '#ffffff' : c,
            drag: 3.5,
            gravity: 0,
          });
        }
        if (ev.finisher) this.shake = Math.max(this.shake, 3.5);
      } else if (ev.type === 'spawn') {
        const c = ENEMIES[ev.cls].color;
        this.rings.push({ x: ev.x, y: ev.y, r0: 44, r1: 8, life: 0.3, maxLife: 0.3, color: c, width: 2 });
      } else if (ev.type === 'relic') {
        const ab = ABILITIES[ev.ability];
        this.relicFlash = 0.55;
        this.relicColor = ab.color;
        this.shake = Math.max(this.shake, 3);
        this.rings.push({ x: ev.x, y: ev.y, r0: 10, r1: 130, life: 0.5, maxLife: 0.5, color: ab.color, width: 4 });
        this.rings.push({ x: ev.x, y: ev.y, r0: 4, r1: 70, life: 0.36, maxLife: 0.36, color: '#ffffff', width: 2 });
        this.spawnParticles(ev.x, ev.y, 30, ab.color, 330, 0.7, 3.4, 120);
        this.texts.push({
          x: ev.x,
          y: ev.y - 54,
          text: `SIGILO · ${ab.label.toUpperCase()}`,
          color: ab.color,
          life: 1.5,
          maxLife: 1.5,
          size: 24,
        });
      } else if (ev.type === 'gate') {
        const ab = ABILITIES[ev.ability];
        this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 38, life: 0.3, maxLife: 0.3, color: ab.color, width: 2.5 });
        this.texts.push({
          x: ev.x - 26,
          y: ev.y - 12,
          text: `SELO: ${ab.label.toUpperCase()}`,
          color: ab.color,
          life: 1.1,
          maxLife: 1.1,
          size: 15,
        });
      } else if (ev.type === 'room') {
        const room = state.world.rooms[ev.index];
        if (room) {
          this.particles = [];
          this.rings = [];
          this.texts = [];
          this.lastRoom = -1;
          this.banner = {
            title: `SALA ${ev.index + 1}/${state.world.rooms.length} · ${SECTION_LABEL[room.label]}`,
            sub: `tema da sala: ${fmtShort(room.start)}–${fmtShort(room.end)} · a música inteira continua`,
            color: `hsl(${room.hue}, 80%, 68%)`,
            t: 2.4,
          };
        }
      }
    }
  }

  private spawnParticles(
    x: number,
    y: number,
    n: number,
    color: string,
    speed: number,
    life: number,
    size: number,
    gravity: number,
  ): void {
    for (let i = 0; i < n; i++) {
      const a = this.rand() * Math.PI * 2;
      const s = speed * (0.35 + this.rand() * 0.85);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - gravity * 0.12,
        life: life * (0.6 + this.rand() * 0.6),
        maxLife: life,
        size: size * (0.6 + this.rand() * 0.7),
        color,
        drag: 2.8,
        gravity,
      });
    }
  }

  private updateEffects(dt: number): void {
    for (const p of this.particles) {
      p.life -= dt;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy = p.vy * d + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const t of this.texts) t.life -= dt;
    this.texts = this.texts.filter((t) => t.life > 0);
    if (this.banner) {
      this.banner.t -= dt;
      if (this.banner.t <= 0) this.banner = null;
    }
  }

  private updateCamera(state: PlatformState, dt: number, snap: boolean): void {
    const room = currentRoom(state);
    const maxCam = Math.max(0, room.width - VIEW_W);
    const p = state.player;
    const target = clamp(p.x - VIEW_W * 0.42 + p.facing * 36, 0, maxCam);
    if (snap) this.cameraX = target;
    else this.cameraX += (target - this.cameraX) * Math.min(1, dt * 7);
    this.cameraX = clamp(this.cameraX, 0, maxCam);
  }

  // ---------- render ----------

  render(state: PlatformState, mouseWorld: { x: number; y: number }, dt: number, paused: boolean, musicTime: number): void {
    const ctx = this.ctx;
    if (!paused) {
      this.animT += dt;
      this.shake = Math.max(0, this.shake - dt * 36);
      this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.5);
      this.relicFlash = Math.max(0, this.relicFlash - dt * 1.4);
      this.updateEffects(dt);
      if (state.player.onGround && Math.abs(state.player.vx) > 30) {
        this.walkPhase += dt * Math.abs(state.player.vx) * 0.055;
      }
    }

    const room = currentRoom(state);
    const frame = frameAt(state.timeline, musicTime);
    const energy = clamp(frame.energy, 0, 1);
    const hue = Math.round(room.hue + (frame.centroid - 0.5) * 50);
    const snap = this.lastRoom !== state.roomIndex;
    this.updateCamera(state, dt, paused || snap);
    this.lastRoom = state.roomIndex;

    // fundo em espaço de tela
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#03040a';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const shx = this.shake > 0 ? (this.rand() * 2 - 1) * this.shake : 0;
    const shy = this.shake > 0 ? (this.rand() * 2 - 1) * this.shake : 0;

    // mundo
    ctx.setTransform(
      this.dpr * this.scale,
      0,
      0,
      this.dpr * this.scale,
      this.dpr * (this.offsetX - this.cameraX * this.scale + shx * this.scale),
      this.dpr * (this.offsetY + shy * this.scale),
    );

    this.drawBackdrop(ctx, room, hue, energy, frame.intensity);
    this.drawAbyss(ctx, room);
    this.drawFloor(ctx, room, hue, energy);
    this.drawPlatforms(ctx, room, hue);
    this.drawShrine(ctx, state, room);
    this.drawGate(ctx, state, room);
    this.drawDoorHints(ctx, state, room);
    if (state.boss) this.drawBoss(ctx, state, musicTime);
    this.drawBossHazards(ctx, state);
    this.drawShocks(ctx, state);
    this.drawBullets(ctx, state);
    this.drawBlastShots(ctx, state);
    this.drawEnemies(ctx, state);
    this.drawPlayer(ctx, state);
    this.drawParticles(ctx);
    this.drawRings(ctx);
    this.drawTexts(ctx);
    if (!paused && state.status === 'playing') this.drawCrosshair(ctx, mouseWorld.x, mouseWorld.y);

    // pós-processamento em espaço de tela
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawPostFx(ctx, state);
  }

  private drawPostFx(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    const s = this.scale;
    const wx = this.offsetX;
    const wy = this.offsetY;
    const ww = VIEW_W * s;
    const wh = 720 * s;
    // vinheta
    const vg = ctx.createRadialGradient(wx + ww / 2, wy + wh / 2, Math.min(ww, wh) * 0.3, wx + ww / 2, wy + wh / 2, Math.max(ww, wh) * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.5)');
    ctx.fillStyle = vg;
    ctx.fillRect(wx, wy, ww, wh);
    // letterbox
    ctx.fillStyle = '#03040a';
    if (wy > 0) {
      ctx.fillRect(0, 0, this.cssW, wy);
      ctx.fillRect(0, wy + wh, this.cssW, this.cssH - (wy + wh));
    }
    if (wx > 0) {
      ctx.fillRect(0, 0, wx, this.cssH);
      ctx.fillRect(wx + ww, 0, this.cssW - (wx + ww), this.cssH);
    }
    if (this.hurtFlash > 0) {
      ctx.fillStyle = `rgba(255, 70, 100, ${this.hurtFlash * 0.3})`;
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }
    if (this.relicFlash > 0) {
      ctx.fillStyle = rgba(this.relicColor, this.relicFlash * 0.28);
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }
    if (state.status === 'playing') {
      const low = state.player.hp / state.player.maxHp;
      if (low > 0 && low < 0.3) {
        const pulse = 0.1 + 0.08 * Math.sin(this.animT * 7);
        ctx.fillStyle = `rgba(255, 50, 80, ${pulse})`;
        ctx.fillRect(0, 0, this.cssW, this.cssH);
      }
    }
    // faixa de título da sala
    if (this.banner) {
      const b = this.banner;
      const k = Math.min(1, (2.4 - b.t) / 0.3) * Math.min(1, b.t / 0.5);
      const cx = wx + ww / 2;
      const cy = wy + 128 * s;
      ctx.save();
      ctx.globalAlpha = clamp(k, 0, 1);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${Math.round(30 * s)}px "Segoe UI", system-ui, sans-serif`;
      ctx.lineWidth = 6;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(3,4,10,0.8)';
      ctx.strokeText(b.title, cx, cy);
      ctx.fillStyle = b.color;
      ctx.fillText(b.title, cx, cy);
      ctx.font = `700 ${Math.round(14 * s)}px "Segoe UI", system-ui, sans-serif`;
      ctx.lineWidth = 4;
      ctx.strokeText(b.sub, cx, cy + 28 * s);
      ctx.fillStyle = '#d7e4fb';
      ctx.fillText(b.sub, cx, cy + 28 * s);
      ctx.restore();
    }
  }

  // ---------- cenário ----------

  private drawBackdrop(
    ctx: CanvasRenderingContext2D,
    room: RoomDef,
    hue: number,
    energy: number,
    intensity: Record<string, number>,
  ): void {
    const cam = this.cameraX;
    // céu
    const g = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    g.addColorStop(0, `hsl(${hue}, 48%, ${5 + energy * 7}%)`);
    g.addColorStop(0.6, `hsl(${hue + 18}, 46%, ${4 + energy * 4}%)`);
    g.addColorStop(1, `hsl(${hue + 30}, 44%, ${3 + energy * 2}%)`);
    ctx.fillStyle = g;
    ctx.fillRect(cam - 40, 0, VIEW_W + 80, GROUND_Y + 2);

    // camada parallax (0.4x)
    const px = cam * 0.4;
    const span = VIEW_W + (room.width - VIEW_W) * 0.4 + 200;
    ctx.save();
    ctx.translate(-px, 0);

    // poeira/estrelas
    for (let i = 0; i < 46; i++) {
      const x = (i * 197.3 + room.index * 91) % span;
      const y = 30 + ((i * 131.7 + room.hue * 3) % 520);
      const tw = 0.35 + 0.35 * Math.sin(this.animT * (0.6 + (i % 5) * 0.25) + i);
      ctx.fillStyle = `hsla(${hue + 30}, 70%, 82%, ${0.12 + tw * 0.25})`;
      ctx.fillRect(x, y, 2, 2);
    }

    // anéis gigantes ao fundo
    const cx = span * 0.5;
    for (let i = 0; i < 3; i++) {
      const r = 210 + i * 118 + energy * 40 + Math.sin(this.animT * 0.7 + i * 1.3) * 8;
      ctx.strokeStyle = `hsla(${hue + 12}, 72%, 66%, ${0.06 + energy * 0.05})`;
      ctx.lineWidth = i === 0 ? 3 : 2;
      ctx.beginPath();
      ctx.arc(cx, 470, r, Math.PI, Math.PI * 2);
      ctx.stroke();
    }

    // "skyline" de equalizador: 5 colunas por canal, altura segue a intensidade do instrumento
    const step = 74;
    const bars = Math.ceil(span / step) + 1;
    for (let i = 0; i < bars; i++) {
      const ch = CHANNEL_IDS[i % CHANNEL_IDS.length]!;
      const v = intensity[ch] ?? 0;
      const x = i * step + (room.index % 3) * 17;
      const h = 46 + v * 300 + Math.sin(this.animT * 1.4 + i * 0.9) * 10 * (0.3 + v);
      const w = 34;
      ctx.fillStyle = rgba(ENEMIES[ch].color, 0.05 + v * 0.13);
      ctx.fillRect(x, GROUND_Y - h, w, h);
      ctx.fillStyle = rgba(ENEMIES[ch].color, 0.14 + v * 0.3);
      ctx.fillRect(x, GROUND_Y - h, w, 3);
    }

    // pilares distantes
    ctx.fillStyle = `hsla(${hue}, 30%, 8%, 0.55)`;
    for (let i = 0; i < 7; i++) {
      const x = 90 + i * (span / 7) + ((room.index * 53 + i * 29) % 60);
      const w = 44 + ((i * 13 + room.index * 7) % 40);
      const h = 200 + ((i * 61 + room.hue) % 230);
      ctx.fillRect(x, GROUND_Y - h, w, h);
      ctx.fillStyle = `hsla(${hue + 20}, 60%, 60%, 0.08)`;
      ctx.fillRect(x + 6, GROUND_Y - h, 3, h);
      ctx.fillStyle = `hsla(${hue}, 30%, 8%, 0.55)`;
    }
    ctx.restore();

    // brilho central
    const rg = ctx.createRadialGradient(cam + VIEW_W * 0.5, GROUND_Y - 60, 40, cam + VIEW_W * 0.5, GROUND_Y - 60, 700);
    rg.addColorStop(0, `hsla(${hue}, 80%, 60%, ${0.07 + energy * 0.1})`);
    rg.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(cam - 40, 0, VIEW_W + 80, GROUND_Y);
  }

  private drawAbyss(ctx: CanvasRenderingContext2D, room: RoomDef): void {
    for (const gap of room.gaps) {
      const g = ctx.createLinearGradient(0, GROUND_Y, 0, ROOM_H + 60);
      g.addColorStop(0, 'rgba(3,4,10,0.25)');
      g.addColorStop(0.5, 'rgba(3,4,10,0.92)');
      g.addColorStop(1, 'rgba(3,4,10,1)');
      ctx.fillStyle = g;
      ctx.fillRect(gap.x0, GROUND_Y, gap.x1 - gap.x0, ROOM_H + 70 - GROUND_Y);
      // pontas dos vãos
      ctx.fillStyle = 'rgba(255, 120, 140, 0.35)';
      ctx.fillRect(gap.x0 - 2, GROUND_Y - 1, 4, 5);
      ctx.fillRect(gap.x1 - 2, GROUND_Y - 1, 4, 5);
      // gradiente de perigo descendo
      const pg = ctx.createLinearGradient(0, GROUND_Y, 0, GROUND_Y + 130);
      pg.addColorStop(0, 'rgba(255, 90, 120, 0.1)');
      pg.addColorStop(1, 'rgba(255, 90, 120, 0)');
      ctx.fillStyle = pg;
      ctx.fillRect(gap.x0 + 3, GROUND_Y + 2, gap.x1 - gap.x0 - 6, 130);
    }
  }

  private drawFloor(ctx: CanvasRenderingContext2D, room: RoomDef, hue: number, energy: number): void {
    for (const s of room.solids) {
      const x = s.x;
      const y = s.y;
      const w = s.w;
      const h = Math.min(s.h, ROOM_H + 70 - y);
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, `hsl(${hue}, 30%, ${13 + energy * 4}%)`);
      g.addColorStop(0.25, `hsl(${hue}, 28%, 8%)`);
      g.addColorStop(1, '#04050c');
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);

      // textura: faixas verticais
      ctx.fillStyle = `hsla(${hue + 20}, 50%, 60%, 0.05)`;
      for (let tx = x + 18; tx < x + w - 10; tx += 46) {
        ctx.fillRect(tx, y + 8, 2, h - 8);
      }
      // topo neon
      ctx.save();
      ctx.shadowColor = `hsl(${hue + 15}, 85%, 62%)`;
      ctx.shadowBlur = 10 + energy * 8;
      ctx.fillStyle = `hsl(${hue + 15}, 85%, ${64 + energy * 10}%)`;
      ctx.fillRect(x, y - 1, w, 3);
      ctx.restore();
      // segunda linha
      ctx.fillStyle = `hsla(${hue + 25}, 90%, 78%, 0.35)`;
      ctx.fillRect(x, y + 5, w, 1.5);
      // bordas dos segmentos
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(x, y + 2, 1.5, 26);
      ctx.fillRect(x + w - 1.5, y + 2, 1.5, 26);
    }
  }

  private drawPlatforms(ctx: CanvasRenderingContext2D, room: RoomDef, hue: number): void {
    for (const p of room.platforms) {
      // corpo
      ctx.fillStyle = 'rgba(9, 14, 28, 0.94)';
      roundRectPath(ctx, p.x, p.y, p.w, p.h, 7);
      ctx.fill();
      // topo iluminado
      ctx.save();
      ctx.shadowColor = `hsl(${hue + 15}, 80%, 62%)`;
      ctx.shadowBlur = 8;
      ctx.fillStyle = `hsl(${hue + 15}, 72%, 70%)`;
      ctx.fillRect(p.x + 5, p.y, p.w - 10, 2.5);
      ctx.restore();
      // contorno
      ctx.strokeStyle = `hsla(${hue + 15}, 70%, 65%, 0.3)`;
      ctx.lineWidth = 1;
      roundRectPath(ctx, p.x, p.y, p.w, p.h, 7);
      ctx.stroke();
      // marca de "atravessável por baixo"
      ctx.fillStyle = 'rgba(255,255,255,0.13)';
      for (let x = p.x + 12; x < p.x + p.w - 10; x += 16) {
        ctx.fillRect(x, p.y + p.h - 4, 7, 1.5);
      }
    }
  }

  private drawShrine(ctx: CanvasRenderingContext2D, state: PlatformState, room: RoomDef): void {
    const rp = room.relicPos;
    if (!rp || !room.relic) return;
    const ab = ABILITIES[room.relic];
    const owned = state.abilities[room.relic];
    // pedestal sobre a plataforma do relicário
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(rp.x - 20, SHRINE_Y - 2, 40, 4);
    ctx.fillStyle = rgba(ab.color, 0.5);
    ctx.fillRect(rp.x - 12, SHRINE_Y - 7, 24, 5);
    if (owned) {
      // relicário vazio (visitado)
      ctx.strokeStyle = rgba(ab.color, 0.28);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, 14, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    const pulse = 0.5 + 0.5 * Math.sin(this.animT * 3.2);
    // feixe de luz
    const beam = ctx.createLinearGradient(0, rp.y - 130, 0, SHRINE_Y);
    beam.addColorStop(0, rgba(ab.color, 0));
    beam.addColorStop(0.55, rgba(ab.color, 0.16 + pulse * 0.08));
    beam.addColorStop(1, rgba(ab.color, 0.02));
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(rp.x - 12, rp.y - 130);
    ctx.lineTo(rp.x + 12, rp.y - 130);
    ctx.lineTo(rp.x + 26, SHRINE_Y);
    ctx.lineTo(rp.x - 26, SHRINE_Y);
    ctx.closePath();
    ctx.fill();
    // halo
    ctx.save();
    ctx.shadowColor = ab.color;
    ctx.shadowBlur = 26 + pulse * 14;
    ctx.translate(rp.x, rp.y + Math.sin(this.animT * 2.2) * 5);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = ab.color;
    roundRectPath(ctx, -11, -11, 22, 22, 5);
    ctx.fill();
    ctx.restore();
    // anel
    ctx.strokeStyle = rgba(ab.color, 0.5 + pulse * 0.3);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(rp.x, rp.y + Math.sin(this.animT * 2.2) * 5, 22 + pulse * 4, 0, Math.PI * 2);
    ctx.stroke();
    // glifo
    ctx.fillStyle = 'rgba(6, 8, 16, 0.9)';
    ctx.font = '900 17px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ab.glyph, rp.x, rp.y + Math.sin(this.animT * 2.2) * 5 + 1);
    // rótulo
    ctx.font = '800 11px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = rgba(ab.color, 0.92);
    ctx.fillText('SIGILO', rp.x, rp.y - 44);
  }

  private drawGate(ctx: CanvasRenderingContext2D, state: PlatformState, room: RoomDef): void {
    const gx = room.width - 46;
    if (!isGateLocked(state, room) || !room.gate) {
      // molduras da porta aberta
      ctx.fillStyle = rgba(PLAYER_COLOR, 0.22);
      ctx.fillRect(gx - 2, 110, 4, 46);
      ctx.fillRect(gx - 2, GROUND_Y - 56, 4, 46);
      return;
    }
    const ab = ABILITIES[room.gate];
    const pulse = 0.5 + 0.5 * Math.sin(this.animT * 4);
    // parede de energia
    const g = ctx.createLinearGradient(0, 0, 0, ROOM_H);
    g.addColorStop(0, rgba(ab.color, 0.05));
    g.addColorStop(0.25, rgba(ab.color, 0.26 + pulse * 0.08));
    g.addColorStop(0.75, rgba(ab.color, 0.26 + pulse * 0.08));
    g.addColorStop(1, rgba(ab.color, 0.05));
    ctx.save();
    ctx.shadowColor = ab.color;
    ctx.shadowBlur = 24;
    ctx.fillStyle = g;
    ctx.fillRect(gx, 0, 26, ROOM_H);
    ctx.restore();
    // linhas de varredura
    ctx.fillStyle = rgba('#ffffff', 0.22);
    const off = (this.animT * 90) % 16;
    for (let y = off; y < ROOM_H; y += 16) {
      ctx.fillRect(gx + 2, y, 22, 2);
    }
    // trilhos
    ctx.fillStyle = rgba(ab.color, 0.9);
    ctx.fillRect(gx - 2, 0, 3, ROOM_H);
    ctx.fillRect(gx + 25, 0, 3, ROOM_H);
    // medalhão com o sigilo exigido
    const mx = gx - 34;
    const my = 296;
    ctx.save();
    ctx.shadowColor = ab.color;
    ctx.shadowBlur = 20;
    ctx.fillStyle = 'rgba(6, 9, 18, 0.92)';
    ctx.beginPath();
    ctx.arc(mx, my, 25, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = ab.color;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = ab.color;
    ctx.font = '900 26px "Segoe UI", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ab.glyph, mx, my + 1);
    ctx.font = '800 12px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(6, 9, 18, 0.85)';
    ctx.fillText(`SELO · ${ab.label.toUpperCase()}`, mx + 1.5, my + 47);
    ctx.fillStyle = ab.color;
    ctx.fillText(`SELO · ${ab.label.toUpperCase()}`, mx, my + 45.5);
    // seta apontando para o portal
    ctx.fillStyle = rgba(ab.color, 0.55 + pulse * 0.35);
    const ax = mx + 36 + Math.sin(this.animT * 5) * 4;
    ctx.beginPath();
    ctx.moveTo(ax, my - 8);
    ctx.lineTo(ax + 12, my);
    ctx.lineTo(ax, my + 8);
    ctx.closePath();
    ctx.fill();
  }

  private drawDoorHints(ctx: CanvasRenderingContext2D, state: PlatformState, room: RoomDef): void {
    const bob = Math.sin(this.animT * 4) * 3;
    if (state.roomIndex > 0) {
      ctx.fillStyle = rgba(PLAYER_COLOR, 0.5);
      ctx.beginPath();
      ctx.moveTo(26 - bob, GROUND_Y - 82);
      ctx.lineTo(14 - bob, GROUND_Y - 72);
      ctx.lineTo(26 - bob, GROUND_Y - 62);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = rgba(PLAYER_COLOR, 0.22);
      ctx.fillRect(6, GROUND_Y - 92, 4, 44);
    }
    // saída direita (quando destrancada)
    if (!isGateLocked(state, room)) {
      const gx = room.width - 46;
      ctx.fillStyle = rgba(PLAYER_COLOR, 0.35 + 0.15 * Math.sin(this.animT * 4));
      ctx.beginPath();
      ctx.moveTo(gx - 14 + bob, GROUND_Y - 82);
      ctx.lineTo(gx - 2 + bob, GROUND_Y - 72);
      ctx.lineTo(gx - 14 + bob, GROUND_Y - 62);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ---------- entidades ----------

  private drawShocks(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    for (const s of state.shocks) {
      const t = 1 - s.life / s.maxLife;
      const fade = Math.max(0, 1 - t);
      const rx = s.r;
      const ry = 10 + rx * 0.16;
      ctx.save();
      ctx.globalAlpha = fade * 0.95;
      ctx.shadowColor = s.color;
      ctx.shadowBlur = 18;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 4.5 - t * 2;
      ctx.beginPath();
      ctx.ellipse(s.x, s.y - 3, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = fade * 0.55;
      ctx.strokeStyle = '#fff2c8';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.ellipse(s.x, s.y - 3, rx * 0.82, ry * 0.82, 0, 0, Math.PI * 2);
      ctx.stroke();
      // "parede" de energia baixa subindo um pouco do chão
      ctx.globalAlpha = fade * 0.2;
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.ellipse(s.x, s.y - 3, rx, ry, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  private drawBullets(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    ctx.lineCap = 'round';
    for (const b of state.bullets) {
      if (b.friendly) {
        const tx = b.x - b.vx * 0.022;
        const ty = b.y - b.vy * 0.022;
        ctx.strokeStyle = rgba(PLAYER_COLOR, 0.5);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.strokeStyle = '#eafff3';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(b.x - (b.x - tx) * 0.42, b.y - (b.y - ty) * 0.42);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        continue;
      }
      const color = b.cls ? ENEMIES[b.cls].color : '#ff6b81';
      const ang = Math.atan2(b.vy, b.vx);
      ctx.save();
      ctx.translate(b.x, b.y);
      if (b.kind === 'wave') {
        // Onda Sub do Basser: arcos rasteiros "))" correndo pelo chão
        const dir = b.vx >= 0 ? 1 : -1;
        ctx.save();
        ctx.scale(dir, 1);
        ctx.shadowColor = color;
        ctx.shadowBlur = 16;
        for (let k = 0; k < 3; k++) {
          ctx.strokeStyle = rgba(color, 0.95 - k * 0.24);
          ctx.lineWidth = 4.2 - k * 0.9;
          ctx.beginPath();
          ctx.arc(-14 + k * 10, 0, 20 - k * 2, -1.15, 1.15);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(255, 240, 214, 0.85)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(-14, 0, 20, -0.9, 0.9);
        ctx.stroke();
        ctx.restore();
        // sombrinha no chão
        ctx.fillStyle = rgba(color, 0.18);
        ctx.beginPath();
        ctx.ellipse(0, 20, 24, 5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'chord') {
        // Crescente de dissonância do Guiter
        ctx.rotate(ang);
        const fade = Math.max(0.2, Math.min(1, b.life / 0.3));
        ctx.globalAlpha = fade;
        ctx.shadowColor = color;
        ctx.shadowBlur = 22;
        for (let k = 0; k < 3; k++) {
          ctx.strokeStyle = k === 0 ? rgba(color, 0.95) : rgba(color, 0.45);
          ctx.lineWidth = k === 0 ? 6 : 3;
          ctx.beginPath();
          ctx.arc(-b.radius * 0.9, 0, b.radius + 8 + k * 7, -1.05, 1.05);
          ctx.stroke();
        }
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#fff0f3';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(-b.radius * 0.9, 0, b.radius + 8, -0.85, 0.85);
        ctx.stroke();
      } else if (b.kind === 'slash') {
        // Arco de power chord (curto alcance)
        ctx.rotate(ang);
        ctx.shadowColor = color;
        ctx.shadowBlur = 16;
        ctx.strokeStyle = rgba(color, 0.95);
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(-b.radius * 0.4, 0, b.radius + 4, -1.3, 1.3);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(-b.radius * 0.4, 0, b.radius + 1, -1.05, 1.05);
        ctx.stroke();
      } else if (b.kind === 'bass') {
        // Orbe de grave do Basser: esfera pesada com anéis de sub-baixo
        ctx.rotate(ang);
        ctx.shadowColor = color;
        ctx.shadowBlur = 18;
        ctx.strokeStyle = rgba(color, 0.45);
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(-26, 0);
        ctx.lineTo(-2, 0);
        ctx.stroke();
        const wob = 1 + 0.12 * Math.sin(this.animT * 18 + b.x * 0.05);
        ctx.fillStyle = '#1c0b12';
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * wob, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * wob, 0, Math.PI * 2);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = rgba('#ffd9c2', 0.85);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * 0.55 * wob, -1.1, 1.1);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * 0.3, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'vibrato') {
        // Nota aguda do Vocal: estrelinha violeta com cauda
        ctx.rotate(ang);
        ctx.strokeStyle = rgba(color, 0.45);
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-18, 0);
        ctx.lineTo(0, 0);
        ctx.stroke();
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const rr = k % 2 === 0 ? b.radius * 1.5 : b.radius * 0.55;
          const a = (k / 8) * Math.PI * 2;
          const px = Math.cos(a) * rr;
          const py = Math.sin(a) * rr;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#1a0b26';
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * 0.36, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // nota do Synth (círculo com anel)
        ctx.rotate(ang);
        const tail = b.kind === 'note' ? 16 : 8;
        ctx.strokeStyle = rgba(color, 0.4);
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-tail, 0);
        ctx.lineTo(0, 0);
        ctx.stroke();
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = rgba('#ffffff', 0.6 + 0.3 * Math.sin(this.animT * 20 + b.x));
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, b.radius + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#06121c';
        ctx.beginPath();
        ctx.arc(0, 0, b.radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /** O CHEFE "A MÚSICA": corpo-astro com rosto, 6 instrumentos orbitando e barra de vida segmentada por seção. */
  /** Projéteis da explosão carregada (C): cometas de fogo em leque atravessando a sala até a lateral. */
  private drawBlastShots(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    for (const s of state.blastShots) {
      const ang = Math.atan2(s.vy, s.vx);
      const pulse = 0.86 + 0.14 * Math.sin(s.age * 36 + s.seed);
      const r = s.radius * pulse;
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(ang);
      // cauda luminosa
      const trail = 58;
      const grad = ctx.createLinearGradient(-trail, 0, 3, 0);
      grad.addColorStop(0, 'rgba(255,159,67,0)');
      grad.addColorStop(0.5, 'rgba(255,159,67,0.5)');
      grad.addColorStop(0.85, 'rgba(255,209,102,0.9)');
      grad.addColorStop(1, 'rgba(255,248,230,0.95)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-trail, 0);
      ctx.quadraticCurveTo(-trail * 0.4, -r * 1.05, 3, -r * 0.68);
      ctx.lineTo(3, r * 0.68);
      ctx.quadraticCurveTo(-trail * 0.4, r * 1.05, -trail, 0);
      ctx.fill();
      // núcleo incandescente
      ctx.shadowColor = '#ff9f43';
      ctx.shadowBlur = 24;
      const core = ctx.createRadialGradient(2, 0, 1, 0, 0, r * 1.3);
      core.addColorStop(0, '#fffaf0');
      core.addColorStop(0.42, '#ffd166');
      core.addColorStop(1, 'rgba(255,120,40,0)');
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      // faíscas girando em volta
      ctx.fillStyle = 'rgba(255,236,190,0.9)';
      for (let k = 0; k < 3; k++) {
        const a = s.age * 22 + s.seed + k * 2.1;
        const ox = Math.cos(a) * r * 0.9 - 6;
        const oy = Math.sin(a) * r * 0.9;
        ctx.beginPath();
        ctx.arc(ox, oy, 1.7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /** Tecla de piano estilizada (marfim com contorno colorido e tecla preta). */
  private drawPianoKeyShape(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    hw: number,
    hh: number,
    color: string,
    alpha: number,
  ): void {
    ctx.save();
    ctx.globalAlpha *= alpha;
    roundRectPath(ctx, x - hw, y - hh, hw * 2, hh * 2, 7);
    ctx.fillStyle = color;
    ctx.fill();
    roundRectPath(ctx, x - hw + 3, y - hh + 3, hw * 2 - 6, hh * 2 - 6, 5);
    ctx.fillStyle = '#fff8e7';
    ctx.fill();
    roundRectPath(ctx, x - hw * 0.34, y - hh + 2, hw * 0.68, hh * 0.95, 3);
    ctx.fillStyle = '#141021';
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillRect(x - hw + 6, y - hh + 5, 3, hh * 2 - 10);
    ctx.restore();
  }

  /**
   * Golpes do chefe (modo boss): AVISOS (delay > 0) e efeitos vivos (live).
   * Cada instrumento tem uma linguagem visual própria e diz como desviar:
   *  - Drummer: anel no chão (pule ou saia da área)
   *  - Basser:  coluna larga no seu X (saia para o lado)
   *  - Guiter:  faixa horizontal na sua altura (suba/desça da faixa)
   *  - Synth:   colunas de equalizador em sequência (vá para uma faixa segura)
   *  - Piano:   teclas caindo com marcador no chão (desvie pelos vãos)
   *  - Vocal:   boca brilhando; depois orbes de vibrato que perseguem (corte/ corra)
   */
  private drawBossHazards(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    const boss = state.boss;
    if (!boss) return;
    const t = this.animT;
    const W = currentRoom(state).width;
    for (const h of state.bossHazards) {
      const color = ENEMIES[h.cls].color;
      const k = clamp(1 - h.delay / Math.max(1e-3, h.delay0), 0, 1); // progresso do aviso 0..1
      const pulse = 0.55 + 0.45 * Math.sin(t * (10 + 10 * k));
      ctx.save();
      if (!h.live) {
        // ================= AVISO (telegrafo) =================
        if (h.kind === 'shock') {
          // Drummer: área da batida no chão; anel tracejado fecha o aviso
          const rMax = h.hw;
          const rNow = rMax * (0.35 + 0.65 * k);
          ctx.globalAlpha = 0.1 + 0.14 * k;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, rMax, 10 + rMax * 0.13, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.45 + 0.5 * k * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 3;
          ctx.setLineDash([12, 9]);
          ctx.lineDashOffset = -t * 60;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, rNow, 9 + rNow * 0.13, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.8;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, rMax, 10 + rMax * 0.13, 0, 0, Math.PI * 2);
          ctx.stroke();
          // marca central
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.45 + 0.5 * k;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, 34 + 22 * k, 6 + 4 * k, 0, 0, Math.PI * 2);
          ctx.fill();
          // setas "pule"
          ctx.globalAlpha = 0.55 + 0.4 * pulse;
          ctx.strokeStyle = '#fff2c8';
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          for (const sx of [-1, 1]) {
            const ax = h.x + sx * 26;
            ctx.beginPath();
            ctx.moveTo(ax - 8, GROUND_Y - 26 - 10 * k);
            ctx.lineTo(ax, GROUND_Y - 42 - 10 * k);
            ctx.lineTo(ax + 8, GROUND_Y - 26 - 10 * k);
            ctx.stroke();
          }
        } else if (h.kind === 'column') {
          // Basser: coluna de grave larga no seu X, setas pesadas caindo
          const x0 = h.x - h.hw;
          const w = h.hw * 2;
          const g = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
          g.addColorStop(0, rgba(color, 0.05));
          g.addColorStop(0.6, rgba(color, 0.14 + 0.16 * k));
          g.addColorStop(1, rgba(color, 0.34 + 0.22 * k));
          ctx.fillStyle = g;
          ctx.fillRect(x0, 0, w, GROUND_Y);
          ctx.globalAlpha = 0.55 + 0.4 * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([14, 10]);
          ctx.lineDashOffset = t * 70;
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x0, GROUND_Y);
          ctx.moveTo(x0 + w, 0);
          ctx.lineTo(x0 + w, GROUND_Y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.45 + 0.4 * pulse;
          ctx.fillStyle = color;
          const fallY = (t * 260) % 150;
          for (let j = 0; j < 4; j++) {
            const yy = 30 + ((fallY + j * 160) % 600);
            const ww = 12 + 12 * k;
            ctx.beginPath();
            ctx.moveTo(h.x - ww, yy);
            ctx.lineTo(h.x + ww, yy);
            ctx.lineTo(h.x, yy + ww * 1.3);
            ctx.closePath();
            ctx.fill();
          }
          ctx.globalAlpha = 0.35 + 0.45 * k;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, h.hw, 9 + h.hw * 0.12, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (h.kind === 'chord') {
          // Synth: pilar de equalizador (arpejo — cada coluna acende em sequência)
          const x0 = h.x - h.hw;
          const w = h.hw * 2;
          ctx.globalAlpha = 0.1 + 0.16 * k;
          ctx.fillStyle = color;
          ctx.fillRect(x0, 0, w, GROUND_Y);
          ctx.globalAlpha = 0.55 + 0.4 * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.2;
          ctx.strokeRect(x0, 0, w, GROUND_Y);
          const bars = 5;
          for (let j = 0; j < bars; j++) {
            const bx = x0 + ((j + 0.5) * w) / bars;
            const bh = 60 + 90 * k + 30 * Math.sin(t * 18 + j * 1.7);
            ctx.globalAlpha = 0.3 + 0.25 * pulse;
            ctx.fillStyle = color;
            ctx.fillRect(bx - (w / bars) * 0.28, GROUND_Y - bh, (w / bars) * 0.56, bh);
          }
          ctx.globalAlpha = 0.4 + 0.4 * k;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, h.hw, 9, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (h.kind === 'lane') {
          // Guiter: faixa horizontal na sua altura; chevrons abrem para os lados
          const y0 = h.y - h.hh;
          const bh = h.hh * 2;
          const g = ctx.createLinearGradient(0, y0, 0, y0 + bh);
          g.addColorStop(0, rgba(color, 0.04));
          g.addColorStop(0.5, rgba(color, 0.22 + 0.2 * k));
          g.addColorStop(1, rgba(color, 0.04));
          ctx.fillStyle = g;
          ctx.fillRect(0, y0, W, bh);
          ctx.globalAlpha = 0.6 + 0.35 * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.4;
          ctx.setLineDash([18, 10]);
          ctx.lineDashOffset = -t * 160;
          ctx.beginPath();
          ctx.moveTo(0, y0);
          ctx.lineTo(W, y0);
          ctx.moveTo(0, y0 + bh);
          ctx.lineTo(W, y0 + bh);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.4 + 0.4 * k * pulse;
          ctx.strokeStyle = '#fff2f4';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(0, h.y);
          ctx.lineTo(W, h.y);
          ctx.stroke();
          const step = 90;
          const shift = (t * 220) % step;
          ctx.globalAlpha = 0.5 + 0.3 * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.4;
          ctx.lineCap = 'round';
          for (let x = shift; x < W; x += step) {
            const dirS = x < W / 2 ? -1 : 1;
            ctx.beginPath();
            ctx.moveTo(x - dirS * 7, h.y - 7);
            ctx.lineTo(x + dirS * 5, h.y);
            ctx.lineTo(x - dirS * 7, h.y + 7);
            ctx.stroke();
          }
        } else if (h.kind === 'key') {
          // Piano: guia vertical + marcador no chão + tecla fantasma descendo
          const x0 = h.x - h.hw;
          const w = h.hw * 2;
          ctx.globalAlpha = 0.22 + 0.25 * k;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.setLineDash([10, 10]);
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x0, GROUND_Y);
          ctx.moveTo(x0 + w, 0);
          ctx.lineTo(x0 + w, GROUND_Y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 0.28 + 0.4 * k;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, h.hw * 1.1, 8 + h.hw * 0.16, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 0.6 + 0.35 * pulse;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, h.hw * 1.1, 8 + h.hw * 0.16, 0, 0, Math.PI * 2);
          ctx.stroke();
          const ghostY = 22 + (GROUND_Y - 70) * k;
          ctx.globalAlpha = 0.35 + 0.35 * k;
          this.drawPianoKeyShape(ctx, h.x, ghostY, h.hw, h.hh, color, 1);
        } else {
          // Vocal: a boca do chefe brilha enquanto junta o fôlego (os orbes nascem dela)
          const bx = boss.x;
          const by = boss.y;
          ctx.globalAlpha = 0.35 + 0.35 * pulse;
          ctx.strokeStyle = color;
          ctx.lineWidth = 2.5;
          ctx.lineCap = 'round';
          for (let j = 0; j < 2; j++) {
            const rr = boss.radius + 10 + j * 12 + 6 * k;
            ctx.beginPath();
            ctx.arc(bx, by, rr, -0.7 + j * 0.3, 0.7 - j * 0.3);
            ctx.stroke();
          }
          ctx.globalAlpha = 0.5 + 0.4 * k;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(bx, by + boss.radius * 0.42, 6 + 8 * k, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // ================= GOLPE VIVO =================
        if (h.kind === 'column' || h.kind === 'chord') {
          // pilar de energia descendo do céu até o chão
          const fade = clamp(h.life / Math.max(1e-3, h.life0), 0, 1);
          const grow = 0.85 + 0.15 * (1 - fade);
          const x0 = h.x - h.hw * grow;
          const w = h.hw * 2 * grow;
          ctx.globalAlpha = fade;
          ctx.shadowColor = color;
          ctx.shadowBlur = 26;
          const g = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
          g.addColorStop(0, rgba(color, 0.15));
          g.addColorStop(0.55, rgba(color, 0.7));
          g.addColorStop(1, 'rgba(255,255,255,0.95)');
          ctx.fillStyle = g;
          ctx.fillRect(x0, 0, w, GROUND_Y);
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.fillRect(h.x - Math.max(3, h.hw * 0.14), 0, Math.max(6, h.hw * 0.28), GROUND_Y);
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(h.x, GROUND_Y, h.hw * (1.2 + (1 - fade) * 0.9), 12 + (1 - fade) * 26, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else if (h.kind === 'lane') {
          // corte horizontal: clarão na faixa + frentes abrindo a partir do chefe
          const fade = clamp(h.life / Math.max(1e-3, h.life0), 0, 1);
          const y0 = h.y - h.hh;
          const bh = h.hh * 2;
          ctx.globalAlpha = fade;
          ctx.shadowColor = color;
          ctx.shadowBlur = 24;
          ctx.fillStyle = rgba(color, 0.65);
          ctx.fillRect(0, y0, W, bh);
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.fillRect(0, h.y - Math.max(2, h.hh * 0.22), W, Math.max(4, h.hh * 0.44));
          ctx.shadowBlur = 0;
          const prog = 1 - fade;
          for (const s of [-1, 1]) {
            const fx = boss.x + s * prog * (W * 0.55);
            ctx.globalAlpha = fade * 0.85;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(fx, y0 - 6);
            ctx.lineTo(fx, y0 + bh + 6);
            ctx.stroke();
          }
        } else if (h.kind === 'key') {
          if (!h.done) {
            // tecla caindo: sombra no chão cresce com a proximidade
            const near = clamp(h.y / GROUND_Y, 0, 1);
            ctx.globalAlpha = 0.25 + 0.35 * near;
            ctx.fillStyle = '#000000';
            ctx.beginPath();
            ctx.ellipse(h.x, GROUND_Y, h.hw * (0.7 + 0.5 * near), 6 + 4 * near, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 0.55 + 0.4 * near;
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(h.x, GROUND_Y, h.hw * 1.1, 8 + h.hw * 0.16, 0, 0, Math.PI * 2);
            ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.shadowColor = color;
            ctx.shadowBlur = 18;
            this.drawPianoKeyShape(ctx, h.x, h.y, h.hw, h.hh, color, 1);
          } else {
            // impacto no chão
            const fade = clamp(h.life / Math.max(1e-3, h.life0), 0, 1);
            ctx.globalAlpha = fade * 0.8;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.ellipse(h.x, GROUND_Y, h.hw * (1.4 + (1 - fade) * 1.6), 12 + (1 - fade) * 12, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = fade;
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.ellipse(h.x, GROUND_Y, h.hw * (1.1 + (1 - fade) * 0.9), 10 + (1 - fade) * 8, 0, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          // orbe de vibrato vivo (persegue; a espada corta)
          ctx.translate(h.x, h.y);
          ctx.save();
          ctx.rotate(Math.atan2(h.vy, h.vx));
          ctx.shadowColor = color;
          ctx.shadowBlur = 18;
          ctx.strokeStyle = rgba(color, 0.5);
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.moveTo(-26, 0);
          ctx.lineTo(-4, 0);
          ctx.stroke();
          // ondulação do vibrato
          ctx.strokeStyle = rgba(color, 0.9);
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (let j = 0; j < 12; j++) {
            const px = -30 - j * 5;
            const py = Math.sin(t * 24 + j * 1.1) * 5 * (j / 11);
            if (j === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.beginPath();
          for (let j = 0; j < 8; j++) {
            const rr = j % 2 === 0 ? h.hw * 1.6 : h.hw * 0.6;
            const a2 = (j / 8) * Math.PI * 2;
            const px = Math.cos(a2) * rr;
            const py = Math.sin(a2) * rr;
            if (j === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#1a0b26';
          ctx.beginPath();
          ctx.arc(0, 0, h.hw * 0.38, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
          ctx.globalAlpha = 0.35 + 0.25 * Math.sin(t * 12);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(0, 0, h.hw + 6, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  private drawBoss(ctx: CanvasRenderingContext2D, state: PlatformState, musicTime: number): void {
    const b = state.boss;
    if (!b) return;
    const frame = frameAt(state.timeline, musicTime);
    const sec = sectionAt(state.timeline, musicTime);
    const secs = state.timeline.sections;
    const phaseIdx = Math.max(0, secs.indexOf(sec));
    const bx = b.x;
    const by = b.y;
    const r = b.radius;
    const t = this.animT;
    const mo = b.motion;
    // a música agora manda no visual: energia (RMS) = tamanho/ritmo/expressão do corpo;
    // intensidade de cada canal = tamanho/brilho do orbe do instrumento
    const energy = clamp(frame.energy, 0, 1);

    // rastro da IA de movimento (deriva/arcos/figura-8/investida/mergulho): bolhas que somem
    if (mo.trail.length > 1) {
      ctx.save();
      for (const pt of mo.trail) {
        const k = clamp(1 - pt.age / BOSS_MOTION.trailLife, 0, 1);
        if (k <= 0) continue;
        ctx.globalAlpha = 0.26 * k * k;
        ctx.fillStyle = '#c77dff';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r * (0.25 + 0.45 * k), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // mergulho: durante o aviso, coluna-alvo no chão e guia vertical (dá tempo de sair)
    const diveAim = mo.mode === 'dive' && mo.modeTime < mo.seg1 ? clamp(1 - mo.modeTime / Math.max(0.01, mo.seg1), 0, 1) : 0;
    if (diveAim > 0) {
      const gx = mo.toX;
      const colW = r * 1.35;
      ctx.save();
      const gradV = ctx.createLinearGradient(0, by, 0, GROUND_Y);
      gradV.addColorStop(0, 'rgba(255,93,115,0)');
      gradV.addColorStop(1, `rgba(255,93,115,${0.22 * diveAim})`);
      ctx.fillStyle = gradV;
      ctx.fillRect(gx - colW / 2, by, colW, GROUND_Y - by);
      ctx.strokeStyle = `rgba(255,93,115,${0.55 * diveAim})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.moveTo(gx - colW / 2, GROUND_Y);
      ctx.lineTo(gx - colW / 2, by);
      ctx.moveTo(gx + colW / 2, GROUND_Y);
      ctx.lineTo(gx + colW / 2, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.6 + 0.3 * Math.sin(t * 30);
      ctx.strokeStyle = '#ff5d73';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(gx, GROUND_Y, colW * (0.9 + 0.2 * diveAim), 11, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(gx - 9, GROUND_Y - 9);
      ctx.lineTo(gx + 9, GROUND_Y + 9);
      ctx.moveTo(gx + 9, GROUND_Y - 9);
      ctx.lineTo(gx - 9, GROUND_Y + 9);
      ctx.stroke();
      ctx.restore();
    }

    // sombra no chão (segue o alvo do mergulho; diminui quando o corpo sobe)
    const shadowX = mo.mode === 'dive' ? mo.toX : bx;
    const shadowK = clamp(1 - (GROUND_Y - by) / 360, 0.45, 1);
    ctx.save();
    ctx.fillStyle = `rgba(0,0,0,${0.35 * (0.5 + 0.5 * shadowK)})`;
    ctx.beginPath();
    ctx.ellipse(shadowX, GROUND_Y + 2, r * 1.15 * shadowK, 8 * shadowK, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // orbes dos 6 instrumentos orbitando (acendem com o canal ativo e pulsam no onset)
    ENEMY_ORDER.forEach((c, i) => {
      const ang = t * (0.4 + 0.9 * energy) + (i / ENEMY_ORDER.length) * Math.PI * 2;
      const orbitR = r + 40 + 12 * energy;
      const ox = bx + Math.cos(ang) * orbitR;
      const oy = by + Math.sin(ang) * (r * 0.62);
      const color = ENEMIES[c].color;
      const active = frame.active[c];
      const inten = frame.intensity[c];
      const on = frame.onset[c];
      // o orbe pulsa na batida do PRÓPRIO canal (onset) e cresce com a intensidade;
      // durante o aviso do golpe ele pulsa forte e a área aparece no chão/arena.
      const acting = b.act !== null && b.act.cls === c;
      const windup = acting && b.act !== null && !b.act.struck;
      const rad = (5 + 15 * inten + on * 6) * (windup ? 1 + 0.12 * Math.sin(t * 22) : 1);
      ctx.save();
      // fio da órbita
      ctx.globalAlpha = active ? 0.12 + 0.22 * inten : 0.06;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bx + Math.cos(ang) * (r * 0.9), by + Math.sin(ang) * (r * 0.55));
      ctx.lineTo(ox, oy);
      ctx.stroke();
      // orbe (apagada quando o canal está calado; acesa e brilhando conforme a intensidade)
      ctx.globalAlpha = active ? 0.45 + 0.55 * inten : 0.2;
      if (active) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 8 + 20 * inten;
      }
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(ox, oy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(5,8,16,0.82)';
      ctx.font = '900 11px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ENEMIES[c].label[0]!, ox, oy + 0.5);
      // pulso de batida: um anel rápido quando o canal do orbe bate (onset)
      if (active && on > 0.24) {
        ctx.globalAlpha = clamp(0.35 + 0.55 * on, 0, 0.9);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(ox, oy, rad + 5 + 6 * Math.min(1, on), 0, Math.PI * 2);
        ctx.stroke();
      }
      // halo de quem está devendo o golpe (aviso até a batida)
      if (acting) {
        const k = b.act ? clamp(1 - b.act.windup / Math.max(0.01, b.act.windup0), 0, 1) : 0;
        ctx.globalAlpha = windup ? 0.55 + 0.35 * Math.sin(t * 18) : 0.28;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = windup ? 3 : 2;
        ctx.beginPath();
        ctx.arc(ox, oy, rad + 11 + k * 6, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    });

    // corpo: orbe-astro com anéis girando e rosto de desenho
    ctx.save();
    ctx.translate(bx, by);
    const pulse = 1 + 0.03 * Math.sin(t * (4 + 7 * energy)) + 0.06 * energy;
    const breath = 0.9 + 0.22 * energy; // o corpo infla e murcha com o volume da música
    ctx.scale(pulse * breath, pulse * breath);
    ctx.shadowColor = '#c77dff';
    ctx.shadowBlur = 14 + 28 * energy;
    const g = ctx.createRadialGradient(-r * 0.25, -r * 0.3, r * 0.15, 0, 0, r);
    g.addColorStop(0, '#3a1d5c');
    g.addColorStop(0.55, '#1b0f33');
    g.addColorStop(1, '#0a0716');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(199,125,255,0.85)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
    ctx.stroke();
    // anéis orbitais girando
    ctx.save();
    ctx.rotate(t * (0.5 + 1.2 * energy));
    ctx.strokeStyle = 'rgba(255,230,168,0.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([14, 10]);
    ctx.beginPath();
    ctx.ellipse(0, 0, r + 22, (r + 22) * 0.42, 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.rotate(-t * 1.7);
    ctx.strokeStyle = 'rgba(76,201,240,0.5)';
    ctx.beginPath();
    ctx.ellipse(0, 0, r + 26, (r + 26) * 0.38, -0.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.setLineDash([]);
    // olhos que seguem o jogador
    const eyeY = -r * 0.16;
    const eyeDX = r * 0.34;
    const look = Math.atan2(state.player.y - 21 - by, state.player.x - bx);
    ctx.fillStyle = '#fff4d6';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(s * eyeDX, eyeY, r * 0.2, r * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#0a0716';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(s * eyeDX + Math.cos(look) * r * 0.07, eyeY + Math.sin(look) * r * 0.08, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
    // sobrancelhas: bravo com pouca vida ou quando a música está ALTA (energia)
    const angry = b.hp < b.maxHp * 0.35;
    const fierce = angry || energy > 0.55;
    ctx.strokeStyle = '#ffe6a8';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    for (const s of [-1, 1]) {
      const tilt = fierce ? 0.22 : 0.04;
      ctx.beginPath();
      ctx.moveTo(s * (eyeDX - r * 0.2), eyeY - r * 0.3 - s * tilt * r);
      ctx.lineTo(s * (eyeDX + r * 0.22), eyeY - r * 0.32 + s * tilt * r);
      ctx.stroke();
    }
    // boca
    ctx.strokeStyle = '#ffe6a8';
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    if (fierce) ctx.arc(0, r * 0.5, r * 0.24, Math.PI * 1.1, Math.PI * 1.9);
    else ctx.arc(0, r * 0.32, r * 0.26, 0.2, Math.PI - 0.2);
    ctx.stroke();
    if (b.flash > 0) {
      ctx.globalAlpha = Math.min(1, b.flash / 0.12) * 0.75;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (b.invuln > 0) {
      ctx.strokeStyle = `rgba(234,255,243,${0.35 + 0.35 * Math.sin(t * 26)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, r + 12, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // rótulo discreto do modo de movimento escolhido pela IA do RMS
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = mo.mode === 'dive' || mo.mode === 'sweep' ? '#ff9aa8' : '#cfd9ee';
    ctx.fillText(bossMotionModeLabel(mo.mode).toUpperCase(), bx, by - r - 20);
    ctx.restore();

    // BARRA DE VIDA DO CHEFE no topo central (segmentos = seções da música)
    const barW = 560;
    const barH = 16;
    const bx0 = (VIEW_W - barW) / 2;
    const by0 = 26;
    ctx.save();
    ctx.fillStyle = 'rgba(6, 8, 18, 0.82)';
    roundRectPath(ctx, bx0 - 4, by0 - 4, barW + 8, barH + 8, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 230, 168, 0.5)';
    ctx.lineWidth = 1.5;
    roundRectPath(ctx, bx0 - 4, by0 - 4, barW + 8, barH + 8, 10);
    ctx.stroke();
    const frac = clamp(b.hp / Math.max(1, b.maxHp), 0, 1);
    const grad = ctx.createLinearGradient(bx0, 0, bx0 + barW, 0);
    grad.addColorStop(0, '#c77dff');
    grad.addColorStop(0.55, '#ff5d73');
    grad.addColorStop(1, '#ffd23f');
    ctx.fillStyle = grad;
    roundRectPath(ctx, bx0, by0, Math.max(6, barW * frac), barH, 7);
    ctx.fill();
    // marcas das fases (divisões por duração das seções)
    ctx.strokeStyle = 'rgba(3, 4, 10, 0.75)';
    ctx.lineWidth = 2;
    const totalDur = Math.max(0.01, state.timeline.duration);
    let acc = 0;
    for (let i = 0; i < secs.length - 1; i++) {
      acc += Math.max(0, secs[i]!.end - secs[i]!.start);
      const x = bx0 + barW * clamp(acc / totalDur, 0, 1);
      ctx.beginPath();
      ctx.moveTo(x, by0);
      ctx.lineTo(x, by0 + barH);
      ctx.stroke();
    }
    // textos: nome do chefe e fase
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#cfd9ee';
    const secLabel = sec.label === 'climax' ? 'CLÍMAX' : sec.label.toUpperCase();
    ctx.fillText(`FASE ${phaseIdx + 1}/${secs.length} · ${secLabel}`, VIEW_W / 2, by0 - 14);
    ctx.font = '900 12px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ffe6a8';
    ctx.fillText('A MÚSICA — CHEFE', VIEW_W / 2, by0 + barH + 16);
    ctx.restore();
  }

  private drawEnemies(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    for (const e of state.enemies) {
      this.drawEnemy(ctx, e, state);
    }
  }

  /** Telegrafo, rastro de bote e nome do golpe: o jogador lê o moveset antes da batida. */
  private drawEnemyFX(ctx: CanvasRenderingContext2D, e: PEnemy, state: PlatformState): void {
    const color = ENEMIES[e.cls].color;
    const cx = e.x;
    const cy = e.y - e.h / 2;
    const r = Math.min(e.w, e.h) / 2 + 1;
    const p = state.player;
    const pcy = p.y - 21;
    const dir = e.facing >= 0 ? 1 : -1;
    const roomW = currentRoom(state).width;

    // classe assinatura da música: aura dupla pulsante (mais forte e mais rara)
    if (e.elite) {
      ctx.save();
      const pulse = 0.5 + 0.5 * Math.sin(this.animT * 4 + e.phase);
      ctx.globalAlpha = 0.34 + 0.26 * pulse;
      ctx.strokeStyle = '#ffe6a8';
      ctx.shadowColor = color;
      ctx.shadowBlur = 14;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 10 + pulse * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.26;
      ctx.setLineDash([5, 7]);
      ctx.lineDashOffset = -this.animT * 26;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 18, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // pulso de batida: anel que expande a cada onset do canal
    if (e.beatPulse > 0 && e.active) {
      const k = 1 - e.beatPulse;
      ctx.save();
      ctx.globalAlpha = e.beatPulse * 0.75;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3 + k * 16, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (e.act === 'windup' && e.move) {
      const ch = clamp(e.charge, 0, 1);
      const move = e.move;
      const pulse = 0.6 + 0.4 * Math.sin(this.animT * 26 + e.phase);
      ctx.save();

      // halo quente + anel de telegrafo que fecha no corpo na hora da batida
      ctx.globalAlpha = 0.4 + 0.45 * ch * pulse;
      ctx.strokeStyle = '#fff4d6';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 9 - ch * 5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalAlpha = 0.25 + 0.4 * ch;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 5]);
      ctx.lineDashOffset = -this.animT * 42;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 34 - ch * 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = 0.38 + 0.5 * ch;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2.4;
      const aim = Math.atan2(pcy - cy, p.x - cx);

      if (move === 'wave') {
        // corredor da onda rasteira
        const gy = Math.min(e.y, GROUND_Y);
        const x0 = e.x + dir * (e.w / 2 + 2);
        const x1 = x0 + dir * (70 + ch * 120);
        ctx.beginPath();
        ctx.moveTo(x0, gy - 2);
        ctx.lineTo(x1, gy - 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x1 + dir * 12, gy - 2);
        ctx.lineTo(x1, gy - 7);
        ctx.lineTo(x1, gy + 3);
        ctx.closePath();
        ctx.fill();
      } else if (move === 'slash' || move === 'finisher' || move === 'risingSlash' || move === 'leapSlash') {
        // arco do corte (maior e mais brilhante no finisher)
        ctx.save();
        ctx.translate(cx, cy);
        if (move === 'risingSlash') {
          ctx.rotate(-Math.PI / 2);
          ctx.scale(dir, 1);
        } else if (move === 'leapSlash') {
          ctx.rotate(aim);
        } else {
          ctx.scale(dir, 1);
        }
        const rad = r + (move === 'finisher' ? 42 : move === 'risingSlash' ? 26 : 24) + ch * 10;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(-r * 0.3, 0, rad, -0.85, 0.85);
        ctx.stroke();
        if (move === 'finisher') {
          ctx.globalAlpha *= 0.6;
          ctx.strokeStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(-r * 0.3, 0, rad + 8, -0.6, 0.6);
          ctx.stroke();
        }
        ctx.restore();
        if (move === 'leapSlash') {
          // parábola tracejada do salto até o alvo
          const tx = clamp(p.x, 30, roomW - 30);
          const sx = cx;
          const sy = e.y - 4;
          const mx = (sx + tx) / 2;
          const my = Math.min(e.y, GROUND_Y) - 170;
          ctx.setLineDash([6, 6]);
          ctx.lineDashOffset = -this.animT * 60;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.quadraticCurveTo(mx, my, tx, GROUND_Y - 4);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else if (move === 'note' || move === 'chordFan' || move === 'vibrato') {
        // pauta de mira: linha única ou leque (maior na classe assinatura)
        const offs =
          move === 'chordFan'
            ? e.elite
              ? [-0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6]
              : [-0.46, -0.23, 0, 0.23, 0.46]
            : move === 'vibrato'
              ? e.elite
                ? [-0.5, -0.25, 0, 0.25, 0.5]
                : [-0.3, 0, 0.3]
              : [0];
        const len = 70 + ch * 90;
        ctx.lineWidth = 1.8;
        for (const off of offs) {
          const a = aim + off;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * (r + 6), cy + Math.sin(a) * (r + 6));
          ctx.lineTo(cx + Math.cos(a) * (r + 6 + len), cy + Math.sin(a) * (r + 6 + len));
          ctx.stroke();
        }
        ctx.globalAlpha *= pulse;
        ctx.beginPath();
        ctx.arc(p.x, pcy, 7, 0, Math.PI * 2);
        ctx.stroke();
      } else if (move === 'bassShot' || move === 'airVolley') {
        // mira do orbe de grave (rajada em leque quando no ar)
        const offs = move === 'airVolley' ? (e.elite ? [-0.26, 0, 0.26] : [-0.14, 0.14]) : [0];
        const len = 90 + ch * 120;
        ctx.lineWidth = 2;
        for (const off of offs) {
          const a = aim + off;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5));
          ctx.lineTo(cx + Math.cos(a) * (r + 5 + len), cy + Math.sin(a) * (r + 5 + len));
          ctx.stroke();
        }
        ctx.globalAlpha *= pulse;
        ctx.beginPath();
        ctx.arc(p.x, pcy, 12 + ch * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, pcy, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (move === 'dive' || move === 'flyBy') {
        // linha pontilhada do bote/rasante (o fly-by atravessa o jogador)
        const len = (move === 'flyBy' ? 150 : 90) + ch * 160;
        ctx.setLineDash([7, 6]);
        ctx.lineDashOffset = -this.animT * 70;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(aim) * (r + 4), cy + Math.sin(aim) * (r + 4));
        ctx.lineTo(cx + Math.cos(aim) * (r + 4 + len), cy + Math.sin(aim) * (r + 4 + len));
        ctx.stroke();
        ctx.setLineDash([]);
        if (move === 'flyBy') {
          ctx.globalAlpha *= 0.7 * pulse;
          ctx.beginPath();
          ctx.arc(p.x, pcy, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else if (move === 'swoop') {
        // curva perseguidora: arco que dobra na direção do jogador
        const len = 120 + ch * 130;
        const nx = Math.cos(aim);
        const ny = Math.sin(aim);
        const px = -ny;
        const py = nx;
        const bend = 26 + ch * 26;
        const ex = cx + nx * (r + len);
        const eyy = cy + ny * (r + len);
        ctx.setLineDash([7, 6]);
        ctx.lineDashOffset = -this.animT * 70;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(cx + nx * (r + 4), cy + ny * (r + 4));
        ctx.quadraticCurveTo(cx + nx * (r + len * 0.5) + px * bend, cy + ny * (r + len * 0.5) + py * bend, ex, eyy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha *= 0.8 * pulse;
        ctx.beginPath();
        ctx.arc(p.x, pcy, 10 + ch * 3, 0, Math.PI * 2);
        ctx.stroke();
      } else if (move === 'staccato' || move === 'arpeggio') {
        // Piano: mira das notas (staccato = 1/2 linhas; arpejo = leque de 5/7)
        const upSign = Math.cos(aim) >= 0 ? -1 : 1;
        const offs =
          move === 'arpeggio'
            ? (e.elite ? [0, 0.13, 0.26, 0.39, 0.52, 0.65, 0.78] : [0, 0.15, 0.3, 0.45, 0.6]).map((v) => v * upSign)
            : e.elite
              ? [-0.1, 0.1]
              : [0];
        const len = 80 + ch * 110;
        ctx.lineWidth = 2;
        for (const off of offs) {
          const a = aim + off;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5));
          ctx.lineTo(cx + Math.cos(a) * (r + 5 + len), cy + Math.sin(a) * (r + 5 + len));
          ctx.stroke();
        }
        ctx.globalAlpha *= pulse;
        ctx.beginPath();
        ctx.arc(p.x, pcy, 8, 0, Math.PI * 2);
        ctx.stroke();
      } else if (move === 'glissando') {
        // Piano: corredor do deslize rasteiro pelo chão
        const gy = e.y;
        const x0 = e.x + dir * (e.w / 2 + 4);
        const x1 = x0 + dir * (110 + ch * 160);
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(x0, gy - 6);
        ctx.lineTo(x1, gy - 6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x0, gy - 2);
        ctx.lineTo(x1, gy - 2);
        ctx.stroke();
        for (let k = 0; k < 3; k++) {
          const cxh = x0 + ((x1 - x0) * (k + 0.5)) / 3;
          ctx.beginPath();
          ctx.moveTo(cxh - dir * 8, gy - 18);
          ctx.lineTo(cxh + dir * 4, gy - 12);
          ctx.lineTo(cxh - dir * 8, gy - 6);
          ctx.stroke();
        }
      } else if (move === 'roll') {
        // corredor da rolagem rasteira
        const gy = e.y;
        const x0 = e.x + dir * (e.w / 2 + 4);
        const x1 = x0 + dir * (100 + ch * 150);
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(x0, gy - 6);
        ctx.lineTo(x1, gy - 6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x0, gy - 2);
        ctx.lineTo(x1, gy - 2);
        ctx.stroke();
        for (let k = 0; k < 3; k++) {
          const cxh = x0 + ((x1 - x0) * (k + 0.5)) / 3;
          ctx.beginPath();
          ctx.moveTo(cxh - dir * 8, gy - 18);
          ctx.lineTo(cxh + dir * 4, gy - 12);
          ctx.lineTo(cxh - dir * 8, gy - 6);
          ctx.stroke();
        }
      } else if (move === 'takeoff') {
        // anel no chão + setas pra cima (decolagem)
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(e.x, Math.min(e.y, GROUND_Y), 20 + ch * 12, 6, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 0.55 + 0.4 * ch;
        for (let k = 0; k < 2; k++) {
          const yy = cy - r - 8 - k * 11 - ch * 6;
          ctx.beginPath();
          ctx.moveTo(cx - 9, yy + 7);
          ctx.lineTo(cx, yy);
          ctx.lineTo(cx + 9, yy + 7);
          ctx.stroke();
        }
      } else if (move === 'bassSlam') {
        // alvo do mergulho no chão + linha do slam
        const tx = basserSlamTargetX(state, e);
        const gy = GROUND_Y;
        ctx.setLineDash([8, 6]);
        ctx.lineDashOffset = -this.animT * 90;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(tx, gy - 6);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.ellipse(tx, gy - 1, 34 + ch * 14 + pulse * 3, 10, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha *= 0.35;
        ctx.beginPath();
        ctx.ellipse(tx, gy - 1, 16 + ch * 8, 4.4, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (move === 'slamJump') {
        // marcador do pouso previsto no chão (sempre no mesmo piso do inimigo)
        const targetX = slamJumpTargetX(state, e);
        const gy = e.y + 1;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.ellipse(targetX, gy, 26 + ch * 10 + pulse * 3, 7, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha *= 0.35;
        ctx.beginPath();
        ctx.ellipse(targetX, gy, 12 + ch * 6, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
        // chevron pra cima no drummer
        ctx.globalAlpha = 0.5 + 0.4 * ch;
        ctx.beginPath();
        ctx.moveTo(cx - 8, cy - r - 10);
        ctx.lineTo(cx, cy - r - 20 - ch * 4);
        ctx.lineTo(cx + 8, cy - r - 10);
        ctx.stroke();
      }
      ctx.restore();
    }

    // rastro de investida/bote/decolagem (roll, flyBy, dive, swoop, takeoff)
    if (e.rushT > 0 && Math.hypot(e.vx, e.vy) > 60) {
      const ang = Math.atan2(e.vy, e.vx);
      ctx.save();
      for (let i = 1; i <= 5; i++) {
        ctx.globalAlpha = 0.32 - i * 0.055;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx - Math.cos(ang) * i * 13, cy - Math.sin(ang) * i * 13, r * (1 - i * 0.13), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawEnemy(ctx: CanvasRenderingContext2D, e: PEnemy, state: PlatformState): void {
    this.drawEnemyFX(ctx, e, state);
    const def = ENEMIES[e.cls];
    const color = def.color;
    const r = Math.min(e.w, e.h) / 2 + 1;
    const cx = e.x;
    const cy = e.y - e.h / 2;
    const pop = e.age < 0.26 ? Math.min(1, e.age / 0.26) : 1;
    const pulse = 1 + 0.06 * e.intensity * Math.sin(this.animT * 11 + e.phase);

    // sombra no chão (para quem não está em voo)
    if (!e.flying) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(e.x, Math.min(e.y + 2, GROUND_Y + 2), e.w * 0.42, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (e.cls === 'basser') {
      // Basser em voo: sombra tênue no chão + jato de sustentação
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.beginPath();
      ctx.ellipse(e.x, GROUND_Y + 2, e.w * 0.5, 3.4, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pop * pulse, pop * pulse);
    ctx.globalAlpha = e.active ? 1 : 0.4;
    if (e.active) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 8 + 18 * e.intensity;
    }
    ctx.fillStyle = color;

    if (e.cls === 'basser') {
      if (e.flying) {
        // asas/estabilizadores + chama do jato quando está em voo
        ctx.save();
        ctx.shadowBlur = 0;
        ctx.fillStyle = rgba(color, 0.75);
        ctx.beginPath();
        ctx.moveTo(-r * 0.2, -r * 0.7);
        ctx.lineTo(-r * 1.5, -r * 1.15);
        ctx.lineTo(-r * 0.8, -r * 0.15);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-r * 0.2, r * 0.7);
        ctx.lineTo(-r * 1.5, r * 1.15);
        ctx.lineTo(-r * 0.8, r * 0.15);
        ctx.closePath();
        ctx.fill();
        const flick = 0.6 + 0.4 * Math.sin(this.animT * 34 + e.phase);
        ctx.fillStyle = rgba('#ffd27a', 0.85);
        ctx.beginPath();
        ctx.moveTo(-r * 0.5, -r * 0.36);
        ctx.lineTo(-r * (1.1 + flick * 0.5), 0);
        ctx.lineTo(-r * 0.5, r * 0.36);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      roundRectPath(ctx, -r * 0.86, -r * 0.86, r * 1.72, r * 1.72, r * 0.28);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(20, 10, 2, 0.5)';
      roundRectPath(ctx, -r * 0.44, -r * 0.44, r * 0.88, r * 0.88, r * 0.16);
      ctx.fill();
    } else if (e.cls === 'guiter') {
      ctx.rotate(e.facing >= 0 ? 0 : Math.PI);
      ctx.beginPath();
      ctx.moveTo(r * 1.25, 0);
      ctx.lineTo(-r * 0.82, -r * 0.95);
      ctx.lineTo(-r * 0.4, 0);
      ctx.lineTo(-r * 0.82, r * 0.95);
      ctx.closePath();
      ctx.fill();
    } else if (e.cls === 'synth') {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(4, 16, 26, 0.55)';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.46, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = rgba(color, 0.55);
      ctx.lineWidth = 1.6;
      ctx.setLineDash([5, 6]);
      ctx.lineDashOffset = -this.animT * 30 * e.orbitDir;
      ctx.beginPath();
      ctx.arc(0, 0, r + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (e.cls === 'vox') {
      ctx.rotate(e.age * 2.6 * e.orbitDir + e.phase);
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? r * 1.32 : r * 0.5;
        const a = (i / 8) * Math.PI * 2;
        const x = Math.cos(a) * rad;
        const y = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.rotate(-(e.age * 2.6 * e.orbitDir + e.phase));
    } else if (e.cls === 'piano') {
      // Piano: teclado (corpo + teclas pretas + teclas brancas)
      roundRectPath(ctx, -r * 1.0, -r * 0.86, r * 2.0, r * 1.7, r * 0.24);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(5, 24, 16, 0.78)';
      for (const k of [-0.62, -0.06, 0.46]) ctx.fillRect(r * k, -r * 0.8, r * 0.2, r * 0.95);
      ctx.fillStyle = 'rgba(234, 255, 243, 0.72)';
      for (const k of [-0.44, 0.12, 0.68]) ctx.fillRect(r * k - r * 0.03, -r * 0.2, r * 0.06, r * 0.82);
    } else {
      // drummer
      ctx.rotate(Math.PI / 4);
      roundRectPath(ctx, -r * 0.8, -r * 0.8, r * 1.6, r * 1.6, r * 0.2);
      ctx.fill();
      ctx.rotate(-Math.PI / 4);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(26, 20, 2, 0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    // flash de acerto
    if (e.hitFlash > 0) {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = `rgba(255,255,255,${Math.min(1, e.hitFlash / 0.12)})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
      ctx.stroke();
    }

    // letra da classe
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(5, 8, 16, 0.85)';
    ctx.font = `900 ${Math.round(r * 0.82)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(def.label[0]!, 0, 1);
    ctx.restore();

    // "congelado": traços de gelo/estático discretos
    if (!e.active && e.age > 0.26) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = 'rgba(200, 225, 255, 0.55)';
      ctx.lineWidth = 1.2;
      const s = Math.min(e.w, e.h) * 0.42;
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * s, cy + Math.sin(a) * s);
        ctx.lineTo(cx + Math.cos(a) * (s + 5), cy + Math.sin(a) * (s + 5));
        ctx.stroke();
      }
      ctx.restore();
    }

    // barra de vida quando ferido
    if (e.hp < e.maxHp && e.hp > 0) {
      const w = Math.max(30, e.w + 4);
      const x = e.x - w / 2;
      const y = e.y - e.h - 10;
      ctx.fillStyle = 'rgba(4, 6, 14, 0.82)';
      ctx.fillRect(x, y, w, 4);
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w * Math.max(0, e.hp / e.maxHp), 4);
    }

    // nome do golpe durante o telegrafo (e no início do strike)
    if (e.move && (e.act === 'windup' || (e.act === 'strike' && e.actDur > 0 && e.actT > e.actDur * 0.5))) {
      const big = BIG_MOVES.has(e.move);
      const label = e.elite ? `★ ${MOVE_LABEL[e.move]}` : MOVE_LABEL[e.move];
      const size = big ? 13 : 10;
      const ly = e.y - e.h - (e.hp < e.maxHp ? 24 : 12) - clamp(e.charge, 0, 1) * 4;
      ctx.save();
      ctx.globalAlpha = e.act === 'windup' ? 0.55 + 0.45 * e.charge : 1;
      ctx.font = `900 ${size}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = 'rgba(4, 6, 14, 0.78)';
      roundRectPath(ctx, e.x - tw / 2, ly - size / 2 - 4, tw, size + 8, 6);
      ctx.fill();
      ctx.fillStyle = big ? '#fff4d6' : color;
      ctx.fillText(label, e.x, ly + 0.5);
      ctx.restore();
    }

    // Debug da IA no Modo teste: intenção atual + porquê da escolha (movesetConfig.ts)
    if (state.sandbox && e.age > 0.2) {
      const aiLabel = !e.active
        ? 'IA pausado · canal calado'
        : e.act === 'windup' && e.move
          ? `IA ${MOVE_LABEL[e.move]} · ${e.intentWhy || 'frase'}`
          : e.act === 'recover'
            ? e.intent === 'respiro'
              ? 'IA respiro · frase'
              : 'IA recupera'
            : `IA ${e.intent || MOVESET[e.cls].pathLabel}`;
      const size = 10;
      const ly = e.y - e.h - (e.hp < e.maxHp ? 40 : 30);
      ctx.save();
      ctx.font = `700 ${size}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(aiLabel).width + 12;
      ctx.fillStyle = 'rgba(4, 6, 14, 0.72)';
      roundRectPath(ctx, e.x - tw / 2, ly - size / 2 - 4, tw, size + 8, 6);
      ctx.fill();
      ctx.strokeStyle = rgba('#ffe6a8', 0.45);
      ctx.lineWidth = 1;
      roundRectPath(ctx, e.x - tw / 2, ly - size / 2 - 4, tw, size + 8, 6);
      ctx.stroke();
      ctx.fillStyle = '#ffe6a8';
      ctx.fillText(aiLabel, e.x, ly + 0.5);
      ctx.restore();
    }
  }

  private drawPlayer(ctx: CanvasRenderingContext2D, state: PlatformState): void {
    const p = state.player;
    if (state.status === 'dead' && p.hp <= 0) return;
    const bx = p.x;
    const by = p.y; // pés
    const h = 40;
    const w = 22;
    const top = by - h;
    const aimAngle = Math.atan2(p.aimY, p.aimX);

    // sombra
    if (p.onGround) {
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath();
      ctx.ellipse(bx, by + 2, 16, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // rastro de investida (segue a direção do dash, inclusive vertical/diagonal)
    if (p.dashT > 0) {
      for (let i = 1; i <= 5; i++) {
        const gx = bx - p.dashDirX * i * 17;
        const gy = by - p.dashDirY * i * 17;
        ctx.globalAlpha = 0.26 - i * 0.04;
        ctx.fillStyle = PLAYER_COLOR;
        roundRectPath(ctx, gx - w / 2, gy - h, w, h, 8);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // asas de planar
    if (p.gliding) {
      const wing = 20 + Math.sin(this.animT * 18) * 2;
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = ABILITIES.glide.color;
      ctx.beginPath();
      ctx.moveTo(bx - w / 2, top + 12);
      ctx.lineTo(bx - w / 2 - wing, top + 26);
      ctx.lineTo(bx - w / 2 - 6, top + 24);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(bx + w / 2, top + 12);
      ctx.lineTo(bx + w / 2 + wing, top + 26);
      ctx.lineTo(bx + w / 2 + 6, top + 24);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = rgba(ABILITIES.glide.color, 0.5);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx - 12, by - 6 - Math.sin(this.animT * 20) * 2);
      ctx.lineTo(bx + 12, by - 6 - Math.sin(this.animT * 20) * 2);
      ctx.stroke();
    }

    // pernas
    const legSwing = p.onGround && Math.abs(p.vx) > 30 ? Math.sin(this.walkPhase) * 5 : 0;
    const inAir = !p.onGround;
    ctx.fillStyle = '#1b6b48';
    roundRectPath(ctx, bx - 8 + legSwing, by - 7 + (inAir ? -2 : 0), 6, 7 + (inAir ? 2 : 0), 3);
    ctx.fill();
    roundRectPath(ctx, bx + 2 - legSwing, by - 7 + (inAir ? -2 : 0), 6, 7 + (inAir ? 2 : 0), 3);
    ctx.fill();

    // corpo
    const blink = p.invuln > 0 && p.dashT <= 0 ? 0.55 + 0.45 * Math.sin(this.animT * 42) : 1;
    ctx.save();
    ctx.globalAlpha = Math.max(0.25, blink);
    ctx.shadowColor = PLAYER_COLOR;
    ctx.shadowBlur = p.dashT > 0 ? 28 : p.invuln > 0 ? 20 : 15;
    ctx.fillStyle = p.hitFlash > 0 ? '#ffd7de' : PLAYER_COLOR;
    roundRectPath(ctx, bx - w / 2, top, w, h - 5, 8);
    ctx.fill();
    ctx.restore();

    // capacete/visor
    ctx.fillStyle = 'rgba(5, 12, 20, 0.82)';
    roundRectPath(ctx, bx - w / 2 + 4, top + 6, w - 8, 8, 4);
    ctx.fill();
    // olho brilhante na direção da mira
    ctx.fillStyle = '#eafff3';
    ctx.beginPath();
    ctx.arc(bx + p.facing * 3.5, top + 10, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // braço + ESPADA apontados para a mira (com arco de golpe ao clicar / X)
    // durante o golpe usa o ângulo registrado no swing (X = direção em que olha; mouse = mira)
    const swinging = p.shootAnim > 0;
    const swingAim = swinging ? p.swingAng : aimAngle;
    const hx0 = bx;
    const hy0 = top + 21;
    const prog = swinging ? clamp(1 - p.shootAnim / P_SWORD_ANIM, 0, 1) : 0;
    const eased = 1 - (1 - prog) * (1 - prog);
    const restOffset = -0.95 * (Math.cos(swingAim) >= 0 ? 1 : -1);
    const bladeAngle = swingAim + (swinging ? -P_SWORD_ARC + eased * P_SWORD_ARC * 2 : restOffset);
    // rastro do arco (crescente que varre na direção do golpe)
    if (swinging) {
      const a0 = swingAim - P_SWORD_ARC;
      const a1 = swingAim - P_SWORD_ARC + eased * P_SWORD_ARC * 2;
      const rad = P_SWORD_RANGE - 24;
      const fade = 1 - eased * 0.55;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = rgba(PLAYER_COLOR, 0.34 * fade);
      ctx.lineWidth = 12;
      ctx.beginPath();
      ctx.arc(hx0, hy0, rad, a0, a1);
      ctx.stroke();
      ctx.strokeStyle = rgba('#eafff3', 0.85 * fade);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(hx0, hy0, rad + 2, a0, a1);
      ctx.stroke();
      ctx.restore();
    }
    const handX = hx0 + Math.cos(swingAim) * 6 + Math.cos(bladeAngle) * 6;
    const handY = hy0 + Math.sin(swingAim) * 6 + Math.sin(bladeAngle) * 6;
    const hiltX = handX + Math.cos(bladeAngle) * 5;
    const hiltY = handY + Math.sin(bladeAngle) * 5;
    const tipX = handX + Math.cos(bladeAngle) * 38;
    const tipY = handY + Math.sin(bladeAngle) * 38;
    // lâmina
    ctx.save();
    ctx.lineCap = 'round';
    ctx.shadowColor = PLAYER_COLOR;
    ctx.shadowBlur = swinging ? 16 : 8;
    ctx.strokeStyle = '#eafff3';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    ctx.moveTo(hiltX, hiltY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.strokeStyle = rgba(PLAYER_COLOR, 0.9);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(hiltX, hiltY);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.restore();
    // guarda (crossguard) e pomo
    const perpX = -Math.sin(bladeAngle);
    const perpY = Math.cos(bladeAngle);
    ctx.strokeStyle = '#b9c8e6';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hiltX - perpX * 5, hiltY - perpY * 5);
    ctx.lineTo(hiltX + perpX * 5, hiltY + perpY * 5);
    ctx.stroke();
    // braço até a mão
    ctx.strokeStyle = '#d8ffec';
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(bx + Math.cos(swingAim) * 3, hy0);
    ctx.lineTo(handX, handY);
    ctx.stroke();
    // mão
    ctx.fillStyle = '#d8ffec';
    ctx.beginPath();
    ctx.arc(handX, handY, 3.4, 0, Math.PI * 2);
    ctx.fill();

    // anel da investida: apagado enquanto está gasta (volta ao tocar o chão)
    if (state.abilities.dash && !p.dashReady && p.dashT <= 0) {
      ctx.strokeStyle = rgba(ABILITIES.dash.color, 0.35);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(bx, top + 17, 22, 0, Math.PI * 2);
      ctx.stroke();
    }

    // barra de carga da explosão ao redor do jogador (cheia = brilho pulsante)
    if (state.status === 'playing' || p.charge > 0) {
      const full = p.charge >= 1;
      const chargeColor = full ? '#ffd166' : '#ffb347';
      ctx.save();
      if (full) {
        ctx.shadowColor = chargeColor;
        ctx.shadowBlur = 14;
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(bx, top + 17, 27, 0, Math.PI * 2);
      ctx.stroke();
      if (p.charge > 0) {
        ctx.strokeStyle = chargeColor;
        ctx.lineWidth = full ? 3 : 2.4;
        ctx.beginPath();
        ctx.arc(bx, top + 17, 27, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(p.charge, 0, 1));
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + a * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawRings(ctx: CanvasRenderingContext2D): void {
    for (const r of this.rings) {
      const t = 1 - r.life / r.maxLife;
      const radius = r.r0 + (r.r1 - r.r0) * t;
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width;
      ctx.beginPath();
      ctx.arc(r.x, r.y, Math.max(0.1, radius), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawTexts(ctx: CanvasRenderingContext2D): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.life / t.maxLife;
      ctx.globalAlpha = Math.min(1, k * 1.6);
      ctx.font = `800 ${t.size}px "Segoe UI", system-ui, sans-serif`;
      ctx.lineWidth = 4;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(3,4,10,0.88)';
      const y = t.y - (1 - k) * 26;
      ctx.strokeText(t.text, t.x, y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, y);
    }
    ctx.globalAlpha = 1;
  }

  private drawCrosshair(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    ctx.save();
    ctx.strokeStyle = rgba(PLAYER_COLOR, 0.85);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.moveTo(x - 16, y);
    ctx.lineTo(x - 6, y);
    ctx.moveTo(x + 6, y);
    ctx.lineTo(x + 16, y);
    ctx.moveTo(x, y - 16);
    ctx.lineTo(x, y - 6);
    ctx.moveTo(x, y + 6);
    ctx.lineTo(x, y + 16);
    ctx.stroke();
    ctx.fillStyle = rgba(PLAYER_COLOR, 0.9);
    ctx.beginPath();
    ctx.arc(x, y, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export type { AbilityId };
