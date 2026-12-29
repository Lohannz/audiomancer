import { frameAt, sectionAt } from '../core/analysis';
import { ENEMIES } from '../core/enemies';
import {
  ARENA_H,
  ARENA_MARGIN,
  ARENA_W,
  DASH_CD,
  type GameState,
  type SimEvent,
} from '../core/sim';
import type { ChannelId } from '../core/types';
import { settings } from './settings';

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

function rgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private cssW = 0;
  private cssH = 0;
  private particles: Particle[] = [];
  private rings: Ring[] = [];
  private texts: FloatText[] = [];
  /** Altura do HUD do topo (px): a arena começa abaixo dele. */
  private topInset = 0;
  private shake = 0;
  private hurtFlash = 0;
  private animT = 0;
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
    const free = Math.max(120, h - this.topInset);
    this.scale = Math.min(w / ARENA_W, free / ARENA_H);
    this.offsetX = (w - ARENA_W * this.scale) / 2;
    this.offsetY = this.topInset + (free - ARENA_H * this.scale) / 2;
  }

  setTopInset(px: number): void {
    if (px === this.topInset) return;
    this.topInset = px;
    this.resize();
  }

  screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.offsetX) / this.scale,
      y: (clientY - rect.top - this.offsetY) / this.scale,
    };
  }

  reset(): void {
    this.particles = [];
    this.rings = [];
    this.texts = [];
    this.shake = 0;
    this.hurtFlash = 0;
  }

  handleEvents(events: SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'shoot') {
        this.spawnParticles(ev.x + Math.cos(ev.angle) * 20, ev.y + Math.sin(ev.angle) * 20, 2, PLAYER_COLOR, 70, 0.14, 2);
      } else if (ev.type === 'hit') {
        const c = ENEMIES[ev.cls].color;
        this.spawnParticles(ev.x, ev.y, 5, c, 150, 0.3, 2.5);
        this.rings.push({ x: ev.x, y: ev.y, r0: 4, r1: 20, life: 0.16, maxLife: 0.16, color: c, width: 2 });
      } else if (ev.type === 'kill') {
        const c = ENEMIES[ev.cls].color;
        this.spawnParticles(ev.x, ev.y, 16, c, 280, 0.55, 3.4);
        this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 58, life: 0.32, maxLife: 0.32, color: c, width: 3 });
        this.texts.push({ x: ev.x, y: ev.y - 18, text: `+${ev.gain}`, color: c, life: 0.85, maxLife: 0.85, size: 17 });
        this.shake = Math.max(this.shake, 2.2);
      } else if (ev.type === 'hurt') {
        this.hurtFlash = 0.55;
        this.shake = Math.max(this.shake, 11);
        this.spawnParticles(ev.x, ev.y, 8, '#ff6b81', 200, 0.35, 3);
      } else if (ev.type === 'dash') {
        this.rings.push({ x: ev.x, y: ev.y, r0: 8, r1: 42, life: 0.22, maxLife: 0.22, color: PLAYER_COLOR, width: 2.5 });
      } else if (ev.type === 'enemyShoot') {
        this.rings.push({ x: ev.x, y: ev.y, r0: 6, r1: 22, life: 0.16, maxLife: 0.16, color: ENEMIES.synth.color, width: 2 });
      } else if (ev.type === 'spawn') {
        const c = ENEMIES[ev.cls].color;
        this.rings.push({ x: ev.x, y: ev.y, r0: 46, r1: 8, life: 0.28, maxLife: 0.28, color: c, width: 2 });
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
  ): void {
    for (let i = 0; i < n; i++) {
      const a = this.rand() * Math.PI * 2;
      const s = speed * (0.35 + this.rand() * 0.85);
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        life: life * (0.6 + this.rand() * 0.6),
        maxLife: life,
        size: size * (0.6 + this.rand() * 0.7),
        color,
        drag: 3.2,
      });
    }
  }

  render(state: GameState, mouseWorld: { x: number; y: number }, dt: number, paused: boolean): void {
    const ctx = this.ctx;
    if (!paused) {
      this.animT += dt;
      this.shake = settings.reduceFx ? 0 : Math.max(0, this.shake - dt * 34);
      this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.5);
      this.updateEffects(dt);
    }

    const frame = frameAt(state.timeline, state.time);
    const section = sectionAt(state.timeline, state.time);
    const energy = frame.energy;
    const hue = 208 + frame.centroid * 190;

    // fundo (espaço da carta)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#070a18';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    // mundo
    const shakeX = this.shake > 0 ? (this.rand() * 2 - 1) * this.shake : 0;
    const shakeY = this.shake > 0 ? (this.rand() * 2 - 1) * this.shake : 0;
    ctx.setTransform(
      this.dpr * this.scale,
      0,
      0,
      this.dpr * this.scale,
      this.dpr * (this.offsetX + shakeX * this.scale),
      this.dpr * (this.offsetY + shakeY * this.scale),
    );

    this.drawFloor(ctx, hue, energy, section.label, state.time);

    // arena clipada para efeitos
    roundRectPath(ctx, ARENA_MARGIN, ARENA_MARGIN, ARENA_W - ARENA_MARGIN * 2, ARENA_H - ARENA_MARGIN * 2, 22);
    ctx.strokeStyle = rgba(PLAYER_COLOR, 0.16 + energy * 0.25);
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.save();
    roundRectPath(ctx, ARENA_MARGIN, ARENA_MARGIN, ARENA_W - ARENA_MARGIN * 2, ARENA_H - ARENA_MARGIN * 2, 22);
    ctx.clip();

    this.drawRings(ctx, 0.5);
    this.drawBullets(ctx, state);
    this.drawEnemies(ctx, state);
    this.drawPlayer(ctx, state);
    this.drawParticles(ctx);
    this.drawRings(ctx, 1.0);
    this.drawTexts(ctx);

    // vinheta interna
    const vg = ctx.createRadialGradient(ARENA_W / 2, ARENA_H / 2, 220, ARENA_W / 2, ARENA_H / 2, 720);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.55)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);

    if (this.hurtFlash > 0) {
      ctx.fillStyle = `rgba(255, 70, 100, ${this.hurtFlash * (settings.reduceFx ? 0.1 : 0.32)})`;
      ctx.fillRect(0, 0, ARENA_W, ARENA_H);
    }
    const lowHp = state.player.hp / state.player.maxHp;
    if (lowHp > 0 && lowHp < 0.3 && state.status === 'playing') {
      const pulse = 0.12 + 0.1 * Math.sin(this.animT * 7);
      ctx.fillStyle = `rgba(255, 50, 80, ${pulse})`;
      ctx.fillRect(0, 0, ARENA_W, ARENA_H);
    }
    ctx.restore();

    // mira
    if (state.status === 'playing') {
      this.drawCrosshair(ctx, mouseWorld.x, mouseWorld.y);
    } else {
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.fillStyle = 'rgba(3,4,10,0.55)';
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }
  }

  private updateEffects(dt: number): void {
    for (const p of this.particles) {
      p.life -= dt;
      const d = Math.exp(-p.drag * dt);
      p.vx *= d;
      p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const t of this.texts) t.life -= dt;
    this.texts = this.texts.filter((t) => t.life > 0);
  }

  private drawFloor(
    ctx: CanvasRenderingContext2D,
    hue: number,
    energy: number,
    label: string,
    time: number,
  ): void {
    ctx.save();
    roundRectPath(ctx, ARENA_MARGIN, ARENA_MARGIN, ARENA_W - ARENA_MARGIN * 2, ARENA_H - ARENA_MARGIN * 2, 22);
    ctx.clip();

    const cx = ARENA_W / 2;
    const cy = ARENA_H / 2;
    const warmth = label === 'climax' ? 22 : label === 'respiro' ? -14 : 0;
    const g = ctx.createRadialGradient(cx, cy, 40, cx, cy, 780);
    g.addColorStop(0, `hsl(${hue + warmth}, 46%, ${7 + energy * 10}%)`);
    g.addColorStop(0.55, `hsl(${hue + warmth}, 42%, ${4 + energy * 4}%)`);
    g.addColorStop(1, '#03040a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);

    // grade que respira com a energia
    const spacing = 64;
    ctx.lineWidth = 1;
    ctx.strokeStyle = `hsla(${hue + warmth}, 70%, 65%, ${0.045 + energy * 0.09})`;
    ctx.beginPath();
    const drift = (this.animT * (6 + energy * 10)) % spacing;
    for (let x = ARENA_MARGIN - spacing + drift; x <= ARENA_W; x += spacing) {
      ctx.moveTo(x, ARENA_MARGIN);
      ctx.lineTo(x, ARENA_H - ARENA_MARGIN);
    }
    for (let y = ARENA_MARGIN - spacing + drift * 0.6; y <= ARENA_H; y += spacing) {
      ctx.moveTo(ARENA_MARGIN, y);
      ctx.lineTo(ARENA_W - ARENA_MARGIN, y);
    }
    ctx.stroke();

    // anéis concêntricos no centro, pulsando com a energia e com o brilho
    ctx.strokeStyle = `hsla(${hue + warmth}, 75%, 68%, ${0.05 + energy * 0.11})`;
    for (let i = 1; i <= 4; i++) {
      const r = 96 * i + energy * 34 + Math.sin(time * 1.7 + i) * 5;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = i === 1 ? 2 : 1;
      ctx.stroke();
    }

    // padrão de energia nas bordas (colunas espectrais estilizadas)
    const bars = 40;
    ctx.fillStyle = `hsla(${hue + warmth}, 80%, 65%, ${0.08 + energy * 0.2})`;
    for (let i = 0; i < bars; i++) {
      const t = i / (bars - 1);
      const h =
        8 +
        energy * 26 +
        Math.sin(i * 0.7 + time * (2 + energy * 2)) * 8 * energy +
        Math.sin(i * 1.9 - time * 1.3) * 5 * energy;
      ctx.fillRect(ARENA_MARGIN + 24 + t * (ARENA_W - ARENA_MARGIN * 2 - 48), ARENA_MARGIN + 6, 5, Math.max(2, h));
      ctx.fillRect(
        ARENA_MARGIN + 24 + t * (ARENA_W - ARENA_MARGIN * 2 - 48),
        ARENA_H - ARENA_MARGIN - 6 - Math.max(2, h),
        5,
        Math.max(2, h),
      );
    }
    ctx.restore();
  }

  private drawRings(ctx: CanvasRenderingContext2D, layer: 0.5 | 1): void {
    for (const r of this.rings) {
      const t = 1 - r.life / r.maxLife;
      const isUnder = r.r1 < 30;
      if ((layer === 0.5) !== isUnder) continue;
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

  private drawTexts(ctx: CanvasRenderingContext2D): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.life / t.maxLife;
      ctx.globalAlpha = Math.min(1, k * 1.6);
      ctx.font = `800 ${t.size}px Bahnschrift, "Segoe UI", system-ui, sans-serif`;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(3,4,10,0.85)';
      const y = t.y - (1 - k) * 26;
      ctx.strokeText(t.text, t.x, y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, y);
    }
    ctx.globalAlpha = 1;
  }

  private drawBullets(ctx: CanvasRenderingContext2D, state: GameState): void {
    for (const b of state.bullets) {
      if (b.friendly) {
        const tx = b.x - b.vx * 0.02;
        const ty = b.y - b.vy * 0.02;
        ctx.strokeStyle = rgba(PLAYER_COLOR, 0.55);
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.strokeStyle = '#eafff3';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(b.x - (b.x - tx) * 0.45, b.y - (b.y - ty) * 0.45);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else {
        const color = ENEMIES.synth.color;
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#06121c';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.radius * 0.42, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private drawEnemies(ctx: CanvasRenderingContext2D, state: GameState): void {
    const player = state.player;
    for (const e of state.enemies) {
      const def = ENEMIES[e.cls];
      const color = def.color;
      const r = e.radius;
      const pop = e.age < 0.28 ? Math.min(1, e.age / 0.28) : 1;
      const pulse = 1 + 0.07 * e.intensity * Math.sin(this.animT * 11 + e.phase);
      ctx.save();
      ctx.translate(e.x, e.y);
      ctx.scale(pop * pulse, pop * pulse);
      ctx.globalAlpha = e.active ? 1 : 0.36;

      if (e.active) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 7 + 18 * e.intensity;
      }

      ctx.fillStyle = color;
      ctx.strokeStyle = rgba(color, 0.9);
      const cls = e.cls;
      if (cls === 'basser') {
        roundRectPath(ctx, -r * 0.82, -r * 0.82, r * 1.64, r * 1.64, r * 0.28);
        ctx.fill();
        ctx.shadowBlur = 0;
        roundRectPath(ctx, -r * 0.42, -r * 0.42, r * 0.84, r * 0.84, r * 0.16);
        ctx.fillStyle = 'rgba(20, 10, 2, 0.5)';
        ctx.fill();
      } else if (cls === 'guiter') {
        const ang = Math.atan2(player.y - e.y, player.x - e.x);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(r * 1.2, 0);
        ctx.lineTo(-r * 0.78, -r * 0.92);
        ctx.lineTo(-r * 0.38, 0);
        ctx.lineTo(-r * 0.78, r * 0.92);
        ctx.closePath();
        ctx.fill();
        ctx.rotate(-ang);
      } else if (cls === 'synth') {
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(4, 16, 26, 0.55)';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = rgba(color, 0.55);
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 6]);
        ctx.lineDashOffset = -this.animT * 30 * e.orbitDir;
        ctx.beginPath();
        ctx.arc(0, 0, r + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (cls === 'piano') {
        // piano: teclado (corpo + teclas pretas)
        roundRectPath(ctx, -r * 0.98, -r * 0.72, r * 1.96, r * 1.44, r * 0.22);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.fillStyle = 'rgba(5, 22, 15, 0.72)';
        for (const k of [-0.62, -0.08, 0.44]) ctx.fillRect(r * k, -r * 0.66, r * 0.2, r * 0.82);
      } else if (cls === 'vox') {
        ctx.rotate(e.age * 2.4 * e.orbitDir + e.phase);
        const star = (rr: number, inner: number) => {
          ctx.beginPath();
          for (let i = 0; i < 8; i++) {
            const rad = i % 2 === 0 ? rr : inner;
            const a = (i / 8) * Math.PI * 2;
            const px = Math.cos(a) * rad;
            const py = Math.sin(a) * rad;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        };
        star(r * 1.3, r * 0.48);
        ctx.fill();
        ctx.rotate(-(e.age * 2.4 * e.orbitDir + e.phase));
      } else {
        // drummer: losango
        ctx.rotate(Math.PI / 4);
        roundRectPath(ctx, -r * 0.78, -r * 0.78, r * 1.56, r * 1.56, r * 0.2);
        ctx.fill();
        ctx.rotate(-Math.PI / 4);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = rgba('#1a1402', 0.55);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.52, 0, Math.PI * 2);
        ctx.stroke();
      }

      // flash de acerto
      if (e.hitFlash > 0) {
        ctx.globalAlpha = Math.max(ctx.globalAlpha, Math.min(1, e.hitFlash / 0.12));
        ctx.shadowBlur = 0;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(0, 0, r + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = e.active ? 1 : 0.36;
      }

      // letra da classe (legibilidade)
      if (e.age > 0.12) {
        ctx.shadowBlur = 0;
        const ch = def.label[0]!;
        ctx.fillStyle = 'rgba(5, 8, 16, 0.82)';
        ctx.font = `900 ${Math.round(r * 0.85)}px Bahnschrift, "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch, 0, 1);
      }
      ctx.restore();

      // barra de vida quando ferido
      if (e.hp < e.maxHp && e.hp > 0) {
        const w = Math.max(26, r * 2.1);
        const x = e.x - w / 2;
        const y = e.y - r - (cls === 'guiter' ? 16 : 12);
        ctx.fillStyle = 'rgba(4, 6, 14, 0.8)';
        ctx.fillRect(x, y, w, 4);
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w * Math.max(0, e.hp / e.maxHp), 4);
      }
    }
  }

  private drawPlayer(ctx: CanvasRenderingContext2D, state: GameState): void {
    const p = state.player;
    if (state.status === 'dead' && p.hp <= 0) return;
    const r = p.radius;

    // rastro do dash
    if (p.dashT > 0) {
      for (let i = 1; i <= 4; i++) {
        const d = i * 16 + 8;
        ctx.globalAlpha = 0.22 - i * 0.04;
        ctx.fillStyle = PLAYER_COLOR;
        ctx.beginPath();
        ctx.arc(p.x - p.dashDirX * d - p.dashDirX * (1 - p.dashT / 0.16) * 20, p.y - p.dashDirY * d, r * (1 - i * 0.1), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // anel de recarga do dash
    const cdFrac = Math.max(0, Math.min(1, p.dashCd / DASH_CD));
    if (cdFrac > 0 && p.dashCd > 0) {
      ctx.strokeStyle = rgba(PLAYER_COLOR, 0.35);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 8, -Math.PI / 2 + (1 - cdFrac) * Math.PI * 2, Math.PI * 1.5);
      ctx.stroke();
    }

    ctx.save();
    ctx.shadowColor = PLAYER_COLOR;
    ctx.shadowBlur = p.invuln > 0 ? 26 : 16;
    ctx.fillStyle = p.hitFlash > 0 ? '#ffd7de' : PLAYER_COLOR;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // núcleo
    ctx.fillStyle = '#06281a';
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.5, 0, Math.PI * 2);
    ctx.fill();

    // canhão / mira
    ctx.strokeStyle = '#eafff3';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(p.x + p.aimX * (r - 1), p.y + p.aimY * (r - 1));
    ctx.lineTo(p.x + p.aimX * (r + 12), p.y + p.aimY * (r + 12));
    ctx.stroke();

    // i-frames
    if (p.invuln > 0) {
      ctx.strokeStyle = rgba('#ffffff', 0.35 + 0.3 * Math.sin(this.animT * 26));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawCrosshair(ctx: CanvasRenderingContext2D, x: number, y: number): void {
    ctx.save();
    ctx.strokeStyle = rgba(PLAYER_COLOR, 0.85);
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(x, y, 10, 0, Math.PI * 2);
    ctx.moveTo(x - 17, y);
    ctx.lineTo(x - 6, y);
    ctx.moveTo(x + 6, y);
    ctx.lineTo(x + 17, y);
    ctx.moveTo(x, y - 17);
    ctx.lineTo(x, y - 6);
    ctx.moveTo(x, y + 6);
    ctx.lineTo(x, y + 17);
    ctx.stroke();
    ctx.fillStyle = rgba(PLAYER_COLOR, 0.9);
    ctx.beginPath();
    ctx.arc(x, y, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export type { ChannelId };
