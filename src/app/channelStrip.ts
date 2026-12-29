import { frameAt } from '../core/analysis';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { beatsOf, firstAfter, pulseAt } from '../core/rhythm';
import type { ChannelId, Timeline } from '../core/types';

/** Quanto do futuro aparece em cada faixa (s). */
const AHEAD = 1.6;
/** Distância da linha de acerto até a borda esquerda da faixa (px). */
const HIT_X = 9;

interface Lane {
  cls: ChannelId;
  root: HTMLButtonElement;
  note: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
  noteText: string;
  state: string;
}

/**
 * Mesa de som do topo: uma faixa por instrumento. As próximas batidas deslizam até a linha de
 * acerto, a barra de baixo é a intensidade e a faixa acende na batida. É a mesma leitura que
 * move os inimigos, então quem olha a faixa vê o golpe chegando.
 */
export class ChannelStrip {
  readonly el: HTMLElement;
  /** Modo teste: a faixa vira o botão que escolhe a classe. */
  onPick?: (cls: ChannelId) => void;
  private lanes: Lane[] = [];

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'strip';
    const sizes = new ResizeObserver(() => this.measure());
    ENEMY_ORDER.forEach((cls, i) => {
      const def = ENEMIES[cls];
      const root = document.createElement('button');
      root.type = 'button';
      root.tabIndex = -1;
      root.className = 'lane';
      root.style.setProperty('--c', def.color);
      root.title = def.label;
      root.innerHTML = `<canvas></canvas><kbd>${i + 1}</kbd><b>${def.label}</b><span class="lane-note"></span>`;
      root.addEventListener('click', () => {
        root.blur(); // senão Enter/Espaço apertariam a faixa no meio do jogo
        this.onPick?.(cls);
      });
      this.el.appendChild(root);
      const canvas = root.querySelector('canvas')!;
      sizes.observe(root);
      this.lanes.push({
        cls,
        root,
        note: root.querySelector('.lane-note') as HTMLElement,
        canvas,
        ctx: canvas.getContext('2d')!,
        w: 0,
        h: 0,
        dpr: 1,
        noteText: '',
        state: '',
      });
    });
  }

  private measure(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const l of this.lanes) {
      const w = l.root.clientWidth;
      const h = l.root.clientHeight;
      if (w === l.w && h === l.h && dpr === l.dpr) continue;
      l.w = w;
      l.h = h;
      l.dpr = dpr;
      l.canvas.width = Math.round(w * dpr);
      l.canvas.height = Math.round(h * dpr);
    }
  }

  /**
   * @param acting instrumento preparando ou dando um golpe agora
   * @param note texto curto na faixa de quem age (como desviar)
   * @param picked classe isolada no Modo teste
   */
  update(tl: Timeline, t: number, loop: boolean, acting: ChannelId | null, note: string, picked: ChannelId | null): void {
    const frame = frameAt(tl, t);
    for (const l of this.lanes) {
      const beats = beatsOf(tl, l.cls);
      const absent = beats.length === 0;
      const on = frame.active[l.cls];
      const text = absent ? 'não toca' : acting === l.cls ? note : '';
      if (text !== l.noteText) l.note.textContent = l.noteText = text;
      const state = `lane${absent ? ' is-absent' : on ? ' is-on' : ''}${acting === l.cls ? ' is-acting' : ''}${
        picked === l.cls ? ' is-picked' : ''
      }`;
      if (state !== l.state) l.root.className = l.state = state;
      if (l.w > 0) this.draw(l, tl, t, loop, frame.intensity[l.cls], on);
    }
  }

  private draw(l: Lane, tl: Timeline, t: number, loop: boolean, intensity: number, on: boolean): void {
    const { ctx, w, h } = l;
    const beats = beatsOf(tl, l.cls);
    const pulse = pulseAt(tl, l.cls, t);
    ctx.setTransform(l.dpr, 0, 0, l.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = ENEMIES[l.cls].color;

    // clarão da batida na faixa inteira
    if (pulse > 0.02) {
      ctx.globalAlpha = 0.34 * pulse;
      ctx.fillRect(0, 0, w, h);
    }
    // intensidade
    ctx.globalAlpha = 0.16;
    ctx.fillRect(0, h - 4, w, 4);
    ctx.globalAlpha = on ? 1 : 0.45;
    ctx.fillRect(0, h - 4, w * Math.min(1, intensity), 4);

    // batidas chegando
    const mid = h - 14;
    const speed = (w - HIT_X) / AHEAD;
    let i = firstAfter(beats, t);
    let turn = 0;
    for (let n = 0; n < 40 && beats.length > 0; n++, i++) {
      if (i >= beats.length) {
        if (!loop || turn > 0) break;
        turn = tl.duration;
        i = 0;
      }
      const b = beats[i]!;
      const wait = b.t + turn - t;
      if (wait > AHEAD) break;
      const tall = 5 + 9 * b.strength;
      ctx.globalAlpha = (1 - wait / AHEAD) * 0.75 + 0.2;
      ctx.fillRect(HIT_X + wait * speed - 1.5, mid - tall / 2, 3, tall);
    }
    // linha de acerto
    ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, pulse * 1.4);
    ctx.fillStyle = '#ffffff';
    const grow = 7 * pulse;
    ctx.fillRect(HIT_X - 1 - pulse, mid - 7 - grow / 2, 2 + 2 * pulse, 14 + grow);
    ctx.globalAlpha = 1;
  }
}
