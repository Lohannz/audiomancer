import { beforeAll, describe, expect, it } from 'vitest';
import { analyzeAudio, frameAt } from '../src/core/analysis';
import { detectOnsets, phrasesOf } from '../src/core/onsets';
import { timelineFromStems } from '../src/core/stemAnalysis';
import { CHANNEL_IDS, type ChannelId, type Timeline } from '../src/core/types';
import { BAND_BPM, matchBeats, renderBand, resampleTo, type Band } from './fixtures/synthBand';

const SR = 44100;

describe('leitura rítmica por stem (banda sintética com gabarito)', () => {
  let band: Band;
  let tl: Timeline;
  beforeAll(() => {
    band = renderBand();
    const mix = resampleTo(band.mix, band.sr, 32000);
    tl = timelineFromStems(analyzeAudio(mix, 32000), mix, band.stems, 32000, band.sr);
  }, 60000);

  it('acha as notas de cada instrumento, sem inventar batidas e com erro de poucos ms', () => {
    for (const c of CHANNEL_IDS) {
      const m = matchBeats(tl.beats![c].map((b) => b.t), band.truth[c]);
      expect(m.precision, `${c} precisão`).toBeGreaterThan(0.95);
      expect(m.recall, `${c} cobertura`).toBeGreaterThan(0.9);
      expect(m.errMs, `${c} erro`).toBeLessThan(8);
      expect(Math.abs(m.biasMs), `${c} viés`).toBeLessThan(8);
    }
  });

  it('canal só fica ativo onde o instrumento toca (nem fantasma, nem aceso para sempre)', () => {
    const at = (name: string) => band.parts.find((p) => p.name === name)!;
    const frac = (c: ChannelId, a: number, b: number) => {
      let yes = 0;
      let n = 0;
      for (let t = a + 0.6; t < b - 0.6; t += 0.05, n++) if (frameAt(tl, t).active[c]) yes++;
      return yes / n;
    };
    const { start: a, end: b } = at('respiro');
    expect(frac('drummer', a, b)).toBe(0);
    expect(frac('basser', a, b)).toBe(0);
    expect(frac('piano', a, b)).toBeGreaterThan(0.9);
    // o stem de piano traz a guitarra vazada no refrão: não pode virar batida
    const r = at('refrao');
    expect(frac('piano', r.start, r.end)).toBe(0);
    expect(frac('drummer', r.start, r.end)).toBeGreaterThan(0.95);
  });

  it('estima o andamento', () => {
    expect(tl.tempo!.bpm).toBeGreaterThan(BAND_BPM - 0.5);
    expect(tl.tempo!.bpm).toBeLessThan(BAND_BPM + 0.5);
  });

  it('as seções acompanham a forma da música', () => {
    for (const p of band.parts.slice(1)) {
      expect(Math.min(...tl.sections.map((s) => Math.abs(s.start - p.start))), p.name).toBeLessThan(0.15);
    }
  });
});

describe('detector de ataques: casos difíceis', () => {
  const tone = (dur: number, fn: (t: number) => number) => {
    const x = new Float32Array(dur * SR);
    for (let i = 0; i < x.length; i++) x[i] = fn(i / SR);
    return x;
  };

  it('grave parado de 41 Hz é UMA batida (o ciclo da onda não conta)', () => {
    const x = tone(4, (t) => (t < 0.5 ? 0 : 0.4 * Math.min(1, (t - 0.5) / 0.01) * Math.sin(2 * Math.PI * 41 * t)));
    expect(detectOnsets(x, SR, 'basser')).toHaveLength(1);
  });

  it('vibrato não vira batida', () => {
    let ph = 0;
    const x = tone(4, (t) => {
      ph += (2 * Math.PI * 440 * Math.pow(2, (0.5 * Math.sin(2 * Math.PI * 6 * t)) / 12)) / SR;
      let v = 0;
      for (let h = 1; h < 6; h++) v += Math.sin(h * ph) / h;
      return t < 0.5 ? 0 : 0.2 * Math.min(1, (t - 0.5) / 0.03) * v;
    });
    expect(detectOnsets(x, SR, 'vox').length).toBeLessThanOrEqual(1);
  });

  it('a batida mais forte recebe acento maior', () => {
    const hits = [0.5, 1, 1.5, 2, 2.5, 3];
    const x = tone(4, (t) => {
      const i = hits.findIndex((h) => t >= h && t < h + 0.2);
      if (i < 0) return 0;
      const d = t - hits[i]!;
      return (i % 2 ? 0.12 : 0.6) * Math.exp(-d / 0.04) * Math.sin(2 * Math.PI * 180 * d);
    });
    const o = detectOnsets(x, SR, 'drummer');
    expect(o).toHaveLength(6);
    for (let i = 0; i < 6; i += 2) expect(o[i]!.strength).toBeGreaterThan(o[i + 1]!.strength + 0.2);
  });

  it('silêncio e entradas quebradas não geram batidas', () => {
    expect(detectOnsets(new Float32Array(SR), SR, 'piano')).toEqual([]);
    expect(detectOnsets(new Float32Array(0), SR, 'piano')).toEqual([]);
  });

  it('frases: junta notas próximas e abre um respiro no silêncio longo', () => {
    const b = [1, 1.5, 2, 2.5, 6, 6.5].map((t) => ({ t, strength: 0.8 }));
    const p = phrasesOf(b, () => false, 10);
    expect(p).toHaveLength(2);
    expect(p[0]![0]).toBe(1);
    expect(p[0]![1]).toBeLessThan(3);
    expect(p[1]![0]).toBe(6);
  });
});
