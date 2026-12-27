import { describe, expect, it } from 'vitest';
import { beatFits, beatViews, chooseMoveAI, pickBeatForMove, type BrainView } from '../src/core/enemyBrains';
import { MOVESET, MOVE_LIGHT_ALT, MOVE_LEAD, MOVE_WEIGHT } from '../src/core/movesetConfig';
import { CHANNEL_IDS, type ChannelId } from '../src/core/types';

function view(cls: ChannelId, patch: Partial<BrainView> = {}): BrainView {
  return {
    cls,
    ex: 0,
    ey: 0,
    px: 300,
    py: 0,
    grounded: true,
    flying: false,
    seq: 1,
    playerAir: false,
    lastMove: null,
    ...patch,
  };
}

describe('IA dos movesets (movesetConfig + enemyBrains)', () => {
  it('cada classe segue a própria frase rítmica (um golpe por batida)', () => {
    const seq = (cls: ChannelId, n: number, patch: Partial<BrainView> = {}) =>
      chooseMoveAI(view(cls, { seq: n, ...patch })).move;
    const air = { flying: true, grounded: false, ey: -120 };
    // cada frase tem golpes + pelo menos um 'rest' (respiro) e recomeça o ciclo
    expect([1, 2, 3, 4, 5, 6].map((n) => seq('drummer', n, { px: 120 }))).toEqual([
      'hop',
      'hop',
      'slamJump',
      'roll',
      'rest',
      'hop',
    ]);
    expect([1, 2, 3, 4, 5].map((n) => seq('basser', n, { px: 120 }))).toEqual(['bassShot', 'wave', 'takeoff', 'rest', 'bassShot']);
    expect([1, 2, 3, 4].map((n) => seq('basser', n, { ...air, seq: n }))).toEqual(['airVolley', 'bassSlam', 'rest', 'airVolley']);
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => seq('guiter', n, { px: 160 }))).toEqual([
      'slash',
      'slash',
      'finisher',
      'rest',
      'leapSlash',
      'rest',
      'slash',
    ]);
    expect([1, 2, 3, 4, 5, 6].map((n) => seq('synth', n, air))).toEqual(['note', 'note', 'note', 'chordFan', 'flyBy', 'rest']);
    expect([1, 2, 3, 4, 5, 6].map((n) => seq('vox', n, air))).toEqual(['dive', 'dive', 'vibrato', 'swoop', 'rest', 'dive']);
    expect([1, 2, 3, 4, 5, 6].map((n) => seq('piano', n, { px: 200 }))).toEqual([
      'staccato',
      'glissando',
      'staccato',
      'arpeggio',
      'rest',
      'staccato',
    ]);
  });

  it('o respiro da frase é protegido: nenhuma regra ataca por cima do rest', () => {
    // Guiter com jogador acima no slot de respiro (seq 4 = slot 3) continua em 'rest'
    expect(chooseMoveAI(view('guiter', { px: 120, py: -130, seq: 4 })).move).toBe('rest');
    // Piano colado no slot de respiro (seq 5 = slot 4) também respira
    expect(chooseMoveAI(view('piano', { px: 80, seq: 5 })).move).toBe('rest');
    // Drummer longe no slot de respiro (seq 5 = slot 4)
    expect(chooseMoveAI(view('drummer', { px: 400, seq: 5 })).move).toBe('rest');
  });

  it('as regras situacionais mudam a escolha e explicam o porquê', () => {
    // Drummer: longe → roll; jogador acima → salto-slam
    let c = chooseMoveAI(view('drummer', { px: 340, seq: 1 }));
    expect(c.move).toBe('roll');
    expect(c.why).toContain('roll');
    expect(chooseMoveAI(view('drummer', { px: 100, py: -120, seq: 1 })).move).toBe('slamJump');
    // Basser: chão e jogador acima → decola
    expect(chooseMoveAI(view('basser', { px: 120, py: -120, seq: 1 })).move).toBe('takeoff');
    // Guiter: acima → rising; longe → leap; perto → frase
    expect(chooseMoveAI(view('guiter', { px: 120, py: -130, seq: 1 })).move).toBe('risingSlash');
    expect(chooseMoveAI(view('guiter', { px: 360, seq: 1 })).move).toBe('leapSlash');
    expect(chooseMoveAI(view('guiter', { px: 160, seq: 1 })).move).toBe('slash');
    // Synth: colou → flyBy para escapar
    c = chooseMoveAI(view('synth', { flying: true, grounded: false, ey: -60, px: 100, py: 0, seq: 1 }));
    expect(c.move).toBe('flyBy');
    expect(c.why).toContain('fly-by');
    // Vocal: colado no slot de dive → vibrato; no slot de swoop mantém a frase
    expect(chooseMoveAI(view('vox', { flying: true, grounded: false, ey: -20, px: 50, py: 0, seq: 1 })).move).toBe('vibrato');
    expect(chooseMoveAI(view('vox', { flying: true, grounded: false, ey: -20, px: 50, py: 0, seq: 4 })).move).toBe('swoop');
    // Piano: colou → glissando (troca de lado); acima → arpejo; não repete glissando em seguida
    expect(chooseMoveAI(view('piano', { px: 80, seq: 1 })).move).toBe('glissando');
    expect(chooseMoveAI(view('piano', { px: 80, seq: 3 })).move).toBe('glissando');
    expect(chooseMoveAI(view('piano', { px: 80, seq: 3, lastMove: 'glissando' })).move).toBe('staccato');
    expect(chooseMoveAI(view('piano', { px: 200, py: -140, seq: 1 })).move).toBe('arpeggio');
    expect(chooseMoveAI(view('piano', { px: 240, seq: 1 })).move).toBe('staccato');
  });

  it('todas as classes têm identidade, frase, caminho e telegrafo para cada golpe', () => {
    for (const cls of CHANNEL_IDS) {
      const cfg = MOVESET[cls];
      expect(cfg.identity.length).toBeGreaterThan(10);
      expect(cfg.path.speed).toBeGreaterThan(0);
      const steps = [
        ...(cfg.phrase ?? []),
        ...(cfg.phrases?.grounded ?? []),
        ...(cfg.phrases?.flying ?? []),
      ];
      // toda classe tem respiro na frase e telegrafo para todos os golpes (inclusive das regras)
      expect(steps).toContain('rest');
      const moves = [...steps.filter((m) => m !== 'rest'), ...cfg.rules.map((r) => r.move)];
      expect(moves.length).toBeGreaterThan(0);
      for (const m of moves) expect(MOVE_LEAD[m]).toBeGreaterThan(0);
      // a escolha devolve um golpe válido e a posição na frase
      const first = chooseMoveAI(view(cls, { seq: 1 }));
      expect(first.phraseLen).toBeGreaterThan(0);
      if (first.move !== 'rest') expect(MOVE_LEAD[first.move]).toBeGreaterThan(0);
    }
  });
});

describe('IA — leitura da batida (força do onset e batida rápida)', () => {
  it('peso dos golpes: pesados exigem batida forte; nenhum médio/pesado sai em batida rápida', () => {
    const strong = { in: 0.6, strength: 0.9, gap: 0.5, ordinal: 1 };
    const weak = { in: 0.6, strength: 0.3, gap: 0.5, ordinal: 1 };
    const fast = { in: 0.6, strength: 0.9, gap: 0.15, ordinal: 1 };
    expect(MOVE_WEIGHT.finisher).toBe(3);
    expect(beatFits('finisher', strong)).toBe(true);
    expect(beatFits('finisher', weak)).toBe(false);
    expect(beatFits('finisher', fast)).toBe(false);
    expect(beatFits('roll', weak)).toBe(true);
    expect(beatFits('roll', fast)).toBe(false);
    expect(beatFits('hop', fast)).toBe(true);
    for (const [from, to] of Object.entries(MOVE_LIGHT_ALT)) {
      const f = MOVE_WEIGHT[from as keyof typeof MOVE_WEIGHT];
      const t = MOVE_WEIGHT[to as keyof typeof MOVE_WEIGHT];
      expect(t).toBeLessThan(f);
    }
  });

  it('golpe pesado espera a batida forte; sem forte à vista sai na fraca; batida rápida rebaixa', () => {
    // finisher (lead 0.55, janela [0.55, 0.90]): fraca em 0.6, forte em 1.1 → espera (null)
    expect(pickBeatForMove([{ in: 0.6, strength: 0.3 }, { in: 1.1, strength: 0.9 }], 0, 'finisher')).toBeNull();
    // com a forte dentro da janela (lead 0.55 + folga 0.08 = 0.63), é ela que recebe o golpe
    expect(pickBeatForMove([{ in: 0.6, strength: 0.3 }, { in: 0.62, strength: 0.9 }], 0, 'finisher')).toEqual({
      move: 'finisher',
      note: '',
      in: 0.62,
    });
    // sem batida forte dentro de waitStrong: sai na fraca mesmo, avisando
    const weakPick = pickBeatForMove([{ in: 0.6, strength: 0.3 }, { in: 3.5, strength: 0.9 }], 0, 'finisher');
    expect(weakPick?.move).toBe('finisher');
    expect(weakPick?.in).toBe(0.6);
    expect(weakPick?.note).toContain('sem batida forte');
    // sequência de batidas rápidas (intervalo 0,11 < fastGap): pesado vira a alternativa leve
    const fastRun = Array.from({ length: 24 }, (_, i) => ({ in: 0.6 + i * 0.11, strength: 0.9 }));
    const fastPick = pickBeatForMove(fastRun, 0, 'finisher');
    expect(fastPick?.move).toBe('slash');
    expect(fastPick?.note).toContain('batida rápida');
    // médio em batida rápida também rebaixa (roll: lead 0.34 + folga 0.08 → janela [0.34, 0.42])
    const rollPick = pickBeatForMove(
      [{ in: 0.36, strength: 0.9 }, { in: 0.47, strength: 0.9 }, { in: 0.58, strength: 0.9 }],
      0,
      'roll',
    );
    expect(rollPick?.move).toBe('hop');
    expect(rollPick?.note).toContain('batida rápida');
    // leve sai em qualquer batida, mesmo rápida (hop: lead 0.16 + folga 0.08 → janela [0.16, 0.24])
    const lightRun = Array.from({ length: 6 }, (_, i) => ({ in: 0.18 + i * 0.11, strength: 0.9 }));
    expect(pickBeatForMove(lightRun, 0, 'hop')).toEqual({ move: 'hop', note: '', in: 0.18 });
    // cedo demais (fora da janela) → espera
    expect(pickBeatForMove([{ in: 2.5, strength: 0.9 }], 0, 'slash')).toBeNull();
    // ordinal segue o contador de batidas e gap é o intervalo até a próxima
    const bvs = beatViews([{ in: 0.5, strength: 0.7 }, { in: 1.0, strength: 0.4 }, { in: 1.5, strength: 0.9 }], 10);
    expect(bvs.map((b) => b.ordinal)).toEqual([11, 12, 13]);
    expect(bvs[0]!.gap).toBeCloseTo(0.5, 6);
    expect(bvs[2]!.gap).toBe(Infinity);
  });
});
