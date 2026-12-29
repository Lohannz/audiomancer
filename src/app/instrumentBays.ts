import { frameAt } from '../core/analysis';
import { ENEMIES, ENEMY_ORDER } from '../core/enemies';
import { pulseAt } from '../core/rhythm';
import type { ChannelId, Timeline } from '../core/types';

/** Barras de cada lado da central. */
const REACH = 6;
/** Atraso entre uma barra e a vizinha (s): o som sai do centro e se espalha. */
const LAG = 0.045;
const STEP = REACH + 1;

/**
 * Equalizador do fundo: seis baias, uma por instrumento, na mesma ordem e coluna das faixas do
 * topo. A barra do centro é o instrumento AGORA e as de fora são o que ele tocou há instantes;
 * nada aqui é sorteado. Só usa globalAlpha e retângulos para não pesar no quadro.
 */
export class InstrumentBays {
  private level = new Float32Array(ENEMY_ORDER.length * STEP);

  /** Lê a música em volta de `t`; `solo` deixa só o instrumento isolado no Modo teste. */
  listen(tl: Timeline, t: number, loop: boolean, solo: ChannelId | null): void {
    ENEMY_ORDER.forEach((c, k) => {
      const heard = solo === null || solo === c ? 1 : 0;
      for (let j = 0; j < STEP; j++) {
        let at = t - j * LAG;
        if (at < 0) at = loop ? at + tl.duration : 0;
        const v = 0.62 * frameAt(tl, at).intensity[c] + 0.5 * pulseAt(tl, c, at);
        this.level[k * STEP + j] = heard * Math.min(1, v) * (1 - j * 0.09);
      }
    });
  }

  /** Sem música (menu): respiração lenta, defasada por instrumento. */
  idle(t: number): void {
    for (let k = 0; k < ENEMY_ORDER.length; k++) {
      for (let j = 0; j < STEP; j++) {
        this.level[k * STEP + j] = (0.3 + 0.16 * Math.sin(t * 1.1 + k * 1.05 - j * 0.42)) * (1 - j * 0.1);
      }
    }
  }

  /** @param strength 0..1: baixa enquanto há golpe avisado, para o telegrafo mandar na tela. */
  draw(ctx: CanvasRenderingContext2D, x0: number, width: number, baseY: number, maxH: number, strength: number, t: number, strings = true): void {
    const bay = width / ENEMY_ORDER.length;
    const slot = bay / (REACH * 2 + 3);
    const bar = slot * 0.62;
    ctx.save();
    ctx.lineWidth = 1.5;
    ENEMY_ORDER.forEach((c, k) => {
      const color = ENEMIES[c].color;
      const cx = x0 + bay * (k + 0.5);
      ctx.fillStyle = color;
      for (let j = -REACH; j <= REACH; j++) {
        const v = this.level[k * STEP + Math.abs(j)]!;
        const h = 6 + v * maxH;
        const x = cx + j * slot - bar / 2;
        ctx.globalAlpha = (0.05 + 0.13 * v) * strength;
        ctx.fillRect(x, baseY - h, bar, h);
        ctx.globalAlpha = (0.12 + 0.5 * v) * strength;
        ctx.fillRect(x, baseY - h, bar, 2.5);
      }
      if (!strings) return;
      // corda do instrumento: parada no silêncio, vibra com o volume
      const amp = 22 * this.level[k * STEP]!;
      const y = baseY - maxH - 26;
      ctx.strokeStyle = color;
      ctx.globalAlpha = (0.1 + 0.3 * this.level[k * STEP]!) * strength;
      ctx.beginPath();
      for (let s = 0; s <= 24; s++) {
        const u = s / 24;
        const wave = Math.sin(u * Math.PI) * Math.sin(u * Math.PI * (4 + k * 2) - t * (9 + k * 2));
        if (s === 0) ctx.moveTo(cx - bay * 0.42, y);
        else ctx.lineTo(cx - bay * 0.42 + u * bay * 0.84, y + wave * amp);
      }
      ctx.stroke();
    });
    ctx.restore();
  }
}
