import { describe, expect, it } from 'vitest';
import { analyzeAudio, frameAt, sectionAt, signatureOf } from '../src/core/analysis';
import { createDemoTrack, DEMO_DURATION } from '../src/core/demo-track';
import { CHANNEL_IDS, type ChannelId } from '../src/core/types';

describe('anÃ¡lise da faixa demo', () => {
  const samples = createDemoTrack();
  const timeline = analyzeAudio(samples, 32000);

  it('cobre a duraÃ§Ã£o e tem frames e seÃ§Ãµes', () => {
    expect(timeline.duration).toBeGreaterThan(DEMO_DURATION - 0.1);
    expect(timeline.frames.length).toBeGreaterThan(DEMO_DURATION * timeline.fps * 0.95);
    expect(timeline.sections.length).toBeGreaterThanOrEqual(3);
    for (const s of timeline.sections) {
      expect(s.end).toBeGreaterThan(s.start);
      const mixSum = CHANNEL_IDS.reduce((a, c) => a + s.mix[c], 0);
      expect(mixSum).toBeCloseTo(1, 5);
    }
  });

  it('energia sobe do comeÃ§o pro clÃ­max', () => {
    const intro = frameAt(timeline, 2).energy;
    const climax = frameAt(timeline, 52).energy;
    expect(climax).toBeGreaterThan(intro + 0.15);
  });

  it('canais acompanham os instrumentos da faixa', () => {
    const activeFraction = (from: number, to: number, ch: ChannelId) => {
      let n = 0;
      let yes = 0;
      for (let t = from; t < to; t += 0.1) {
        const f = frameAt(timeline, t);
        if (f.active[ch]) yes++;
        n++;
      }
      return yes / n;
    };

    // SÃ³ baixo (0â€“7s): Basser ativo, Guiter/Synth/Vox inativos
    expect(activeFraction(1, 7, 'basser')).toBeGreaterThan(0.7);
    expect(activeFraction(1, 7, 'guiter')).toBeLessThan(0.2);
    expect(activeFraction(1, 7, 'synth')).toBeLessThan(0.2);
    expect(activeFraction(1, 7, 'vox')).toBeLessThan(0.2);
    expect(activeFraction(1, 7, 'drummer')).toBeLessThan(0.2);

    // Verso (9â€“19s): baixo + bateria
    expect(activeFraction(9, 19, 'drummer')).toBeGreaterThan(0.4);
    expect(activeFraction(9, 19, 'basser')).toBeGreaterThan(0.6);
    expect(activeFraction(9, 19, 'guiter')).toBeLessThan(0.3);

    // Groove (22â€“39s): guitarra ativa e tocando
    expect(activeFraction(22, 39, 'guiter')).toBeGreaterThan(0.4);
    expect(activeFraction(22, 39, 'vox')).toBeLessThan(0.2);
    expect(activeFraction(22, 39, 'synth')).toBeLessThan(0.3);

    // Breakdown (41â€“47s): pad/synth, sem baixo/bateria
    expect(activeFraction(41, 47, 'synth')).toBeGreaterThan(0.7);
    expect(activeFraction(41, 47, 'basser')).toBeLessThan(0.2);
    expect(activeFraction(41, 47, 'drummer')).toBeLessThan(0.2);

    // ClÃ­max (49â€“59s): tudo, inclusive Vox
    expect(activeFraction(49, 59, 'vox')).toBeGreaterThan(0.5);
    expect(activeFraction(49, 59, 'drummer')).toBeGreaterThan(0.4);
    expect(activeFraction(49, 59, 'guiter')).toBeGreaterThan(0.5);
    expect(activeFraction(49, 59, 'basser')).toBeGreaterThan(0.5);
    expect(activeFraction(49, 59, 'synth')).toBeGreaterThan(0.5);
  });

  it('seÃ§Ãµes reconhecem o respiro e o clÃ­max', () => {
    const breakdown = sectionAt(timeline, 43);
    const climax = sectionAt(timeline, 52);
    expect(breakdown.label).toBe('respiro');
    expect(climax.label).toBe('climax');
    expect(climax.energy).toBeGreaterThan(breakdown.energy);
  });
});

describe('assinatura da mÃºsica', () => {
  const demo = analyzeAudio(createDemoTrack(), 32000);

  it('faixa sem vocal em destaque usa o instrumento mais presente (demo = Basser)', () => {
    const sig = signatureOf(demo);
    expect(sig.vocal).toBe(false);
    expect(sig.cls).toBe('basser');
    expect(sig.vocalPresence).toBeLessThan(0.32);
  });

  it('voz sintetizada sustentada em boa parte da faixa vira a classe assinatura (Vocal)', () => {
    const fps = 30;
    const n = 300;
    const frames = Array.from({ length: n }, () => ({
      energy: 0.5,
      centroid: 0.6,
      intensity: { drummer: 0.2, basser: 0.2, guiter: 0.2, synth: 0.2, vox: 0.45, piano: 0 },
      onset: { drummer: 0, basser: 0, guiter: 0, synth: 0, vox: 0, piano: 0 },
      active: { drummer: false, basser: false, guiter: false, synth: false, vox: true, piano: false },
    }));
    const tl = {
      fps,
      duration: n / fps,
      frames,
      sections: [
        {
          start: 0,
          end: n / fps,
          label: 'climax' as const,
          energy: 0.5,
          mix: { drummer: 0.1, basser: 0.1, guiter: 0.1, synth: 0.2, vox: 0.5, piano: 0 },
        },
      ],
    };
    const sig = signatureOf(tl);
    expect(sig.vocal).toBe(true);
    expect(sig.cls).toBe('vox');
    expect(sig.vocalPresence).toBeGreaterThan(0.9);
  });
});
