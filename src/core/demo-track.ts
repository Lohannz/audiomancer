import { ANALYSIS_SAMPLE_RATE as SR } from './analysis';
import { createRng } from './rng';

/**
 * Faixa demo sintetizada inteiramente em código (sem assets): 120 BPM, 32
 * compassos (64 s), com seções e os cinco canais separados por instrumento
 * para exercitar a análise. Estrutura:
 *   0–4   bars: só baixo            (Basser)
 *   4–10  bars: baixo + bateria     (+ Drummer)
 *   10–20 bars: + guitarra          (+ Guiter)
 *   20–24 bars: só pad/synth        (Synth, respiro)
 *   24–30 bars: tudo + lead agudo   (+ Vox, clímax)
 *   30–32 bars: baixo (outro)
 */
export const DEMO_BPM = 120;
export const DEMO_BARS = 32;
export const DEMO_DURATION = DEMO_BARS * 4 * (60 / DEMO_BPM);

type Style = 'bassSolo' | 'verse' | 'groove' | 'breakdown' | 'climax' | 'outro';

function styleOfBar(bar: number): Style {
  if (bar < 4) return 'bassSolo';
  if (bar < 10) return 'verse';
  if (bar < 20) return 'groove';
  if (bar < 24) return 'breakdown';
  if (bar < 30) return 'climax';
  return 'outro';
}

function addBass(out: Float32Array, t0: number, dur: number, freq: number, amp: number): void {
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const env = Math.min(1, t / 0.006) * Math.exp(-t / 0.5) * Math.min(1, (dur - t) / 0.02);
    phase += (2 * Math.PI * freq) / SR;
    const v = Math.sin(phase) + 0.32 * Math.sin(2 * phase) + 0.1 * Math.sin(3 * phase);
    out[start + n] = out[start + n]! + amp * env * v;
  }
}

function addPluck(out: Float32Array, t0: number, freq: number, amp: number): void {
  const dur = 0.26;
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const env = Math.min(1, t / 0.003) * Math.exp(-t / 0.085) * Math.min(1, (dur - t) / 0.02);
    const v =
      Math.sin(2 * Math.PI * freq * t) +
      0.42 * Math.sin(4 * Math.PI * freq * t) +
      0.16 * Math.sin(6 * Math.PI * freq * t);
    out[start + n] = out[start + n]! + amp * env * v;
  }
}

function addKick(out: Float32Array, t0: number, amp: number): void {
  const dur = 0.22;
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const f = 44 + 110 * Math.exp(-t * 30);
    phase += (2 * Math.PI * f) / SR;
    const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.075) * Math.min(1, (dur - t) / 0.015);
    out[start + n] = out[start + n]! + amp * env * Math.sin(phase);
  }
}

function addSnare(out: Float32Array, t0: number, amp: number, rng: () => number): void {
  const dur = 0.15;
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  let lp = 0;
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const env = Math.min(1, t / 0.001) * Math.exp(-t / 0.04) * Math.min(1, (dur - t) / 0.01);
    const noise = rng() * 2 - 1;
    lp += 0.06 * (noise - lp); // passa-baixa ~300 Hz: percussão sem invadir mid/agudos
    const body = 0.55 * Math.sin(2 * Math.PI * 160 * t);
    out[start + n] = out[start + n]! + amp * env * (0.7 * lp + body);
  }
}

function addPad(out: Float32Array, t0: number, dur: number, freq: number, amp: number): void {
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const env = Math.min(1, t / 0.12) * Math.min(1, (dur - t) / 0.18);
    const v = Math.sin(2 * Math.PI * freq * t) + 0.05 * Math.sin(4 * Math.PI * freq * t);
    out[start + n] = out[start + n]! + amp * env * v;
  }
}

function addVox(out: Float32Array, t0: number, dur: number, freq: number, amp: number): void {
  const start = Math.floor(t0 * SR);
  const len = Math.min(out.length - start, Math.floor(dur * SR));
  let phase = 0;
  for (let n = 0; n < len; n++) {
    const t = n / SR;
    const env = Math.min(1, t / 0.012) * Math.exp(-t / 0.22) * Math.min(1, (dur - t) / 0.02);
    const vib = 1 + 0.012 * Math.sin(2 * Math.PI * 6 * t);
    phase += (2 * Math.PI * freq * vib) / SR;
    out[start + n] = out[start + n]! + amp * env * Math.sin(phase);
  }
}

export function createDemoTrack(): Float32Array {
  const total = Math.ceil(DEMO_DURATION * SR);
  const out = new Float32Array(total);
  const rng = createRng(0xa1d10);
  const beat = 60 / DEMO_BPM;
  const barSec = 4 * beat;
  const stepSec = barSec / 16;

  const roots = [55, 55, 65.41, 73.42, 55, 55, 82.41, 73.42];
  const guitarNotes = [220, 293.66, 261.63, 329.63, 220, 293.66, 261.63, 392];
  const voxNotes = [3136, 3520, 2793.8, 4186, 3520, 3136];
  const synthRoots = [1046.5, 1046.5, 880, 1174.66];

  for (let bar = 0; bar < DEMO_BARS; bar++) {
    const t0 = bar * barSec;
    const style = styleOfBar(bar);
    const root = roots[bar % roots.length]!;
    const hasDrums = style === 'verse' || style === 'groove' || style === 'climax';
    const hasBass = style === 'bassSolo' || style === 'verse' || style === 'groove' || style === 'climax' || style === 'outro';
    const hasGuitar = style === 'groove' || style === 'climax';
    const hasPad = style === 'breakdown' || style === 'climax';
    const hasVox = style === 'climax';

    // Basser: notas longas no começo/fim; colcheias no resto
    if (hasBass) {
      const sparse = style === 'bassSolo' || style === 'outro';
      const steps = sparse ? [0, 8] : [0, 2, 4, 6, 8, 10, 12, 14];
      for (const s of steps) {
        const accent = s % 8 === 0 ? 0.3 : 0.25;
        const f = !sparse && (s === 4 || s === 12) ? root * 1.5 : root;
        addBass(out, t0 + s * stepSec, sparse ? 0.95 : 0.22, f, accent);
      }
    }

    // Drummer: bumbo (1 e 3) + caixa (2 e 4), com síncope no clímax
    if (hasDrums) {
      const kickAmp = style === 'verse' ? 0.24 : 0.3;
      addKick(out, t0 + 0 * stepSec, kickAmp);
      addKick(out, t0 + 8 * stepSec, kickAmp);
      if (style === 'climax') {
        addKick(out, t0 + 6 * stepSec, 0.18);
        addKick(out, t0 + 14 * stepSec, 0.18);
      }
      addSnare(out, t0 + 4 * stepSec, 0.17, rng);
      addSnare(out, t0 + 12 * stepSec, 0.17, rng);
      if (style === 'climax') {
        addSnare(out, t0 + 15 * stepSec, 0.1, rng);
      }
    }

    // Guiter: dedilhado em colcheias
    if (hasGuitar) {
      for (let e = 0; e < 8; e++) {
        const note = guitarNotes[(e + bar) % guitarNotes.length]!;
        addPluck(out, t0 + e * 2 * stepSec, note, e % 2 === 0 ? 0.16 : 0.12);
      }
    }

    // Synth: pad sustentado (dois tons)
    if (hasPad) {
      const sr = synthRoots[bar % synthRoots.length]!;
      const amp = style === 'breakdown' ? 0.07 : 0.055;
      const dur = barSec * 0.95;
      addPad(out, t0, dur, sr, amp);
      addPad(out, t0, dur, sr * 1.5, amp * 0.75);
    }

    // Vox: lead agudo em semínimas/colcheias no clímax
    if (hasVox) {
      for (let b = 0; b < 4; b++) {
        const note = voxNotes[(b + bar * 2) % voxNotes.length]!;
        addVox(out, t0 + b * beat, 0.42, note, 0.05);
      }
      addVox(out, t0 + 3.5 * beat, 0.2, voxNotes[(bar + 3) % voxNotes.length]!, 0.035);
    }
  }

  // Fade final e normalização para pico 0.85
  const fadeLen = Math.floor(0.4 * SR);
  for (let i = 0; i < fadeLen && i < total; i++) {
    out[total - 1 - i] = out[total - 1 - i]! * (i / fadeLen);
  }
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(out[i]!));
  if (peak > 0) {
    const g = 0.85 / peak;
    for (let i = 0; i < total; i++) out[i] = out[i]! * g;
  }
  return out;
}
