import { ANALYSIS_SAMPLE_RATE } from '../core/analysis';
import type { ChannelId } from '../core/types';
import { resampleMono } from '../ml/fft';
import { settings } from './settings';

export interface DecodedStereo {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

interface IsoFilterSpec {
  type: BiquadFilterType;
  freq: number;
  q?: number;
  gain?: number;
}

interface IsoBandSpec {
  /** Até 4 filtros em série (slots não usados viram allpass, ou seja, neutros). */
  filters: IsoFilterSpec[];
  /** Compensação de volume do canal isolado. */
  gain: number;
  /** Drummer é transiente: além dos filtros, o laboratório fecha/abre o gate no ritmo. */
  gate: boolean;
}

/**
 * Isolamento de canal para o modo teste: cada classe é uma região do espectro
 * (as MESMAS bandas que a análise usa para decidir os ataques). Filtros em
 * cascata atenuam o resto da música; o Drummer (transientes de banda larga)
 * usa um filtro de presença + gate de percussão.
 */
const ISO_BANDS: Record<ChannelId, IsoBandSpec> = {
  basser: {
    filters: [
      { type: 'lowpass', freq: 200, q: 0.707 },
      { type: 'lowpass', freq: 200, q: 0.707 },
    ],
    gain: 1.25,
    gate: false,
  },
  guiter: {
    filters: [
      { type: 'highpass', freq: 250, q: 0.707 },
      { type: 'highpass', freq: 250, q: 0.707 },
      { type: 'lowpass', freq: 820, q: 0.707 },
      { type: 'lowpass', freq: 820, q: 0.707 },
    ],
    gain: 1.35,
    gate: false,
  },
  synth: {
    filters: [
      { type: 'highpass', freq: 800, q: 0.707 },
      { type: 'highpass', freq: 800, q: 0.707 },
      { type: 'lowpass', freq: 2500, q: 0.707 },
      { type: 'lowpass', freq: 2500, q: 0.707 },
    ],
    gain: 1.45,
    gate: false,
  },
  vox: {
    filters: [
      { type: 'highpass', freq: 2500, q: 0.707 },
      { type: 'highpass', freq: 2500, q: 0.707 },
      { type: 'lowpass', freq: 9500, q: 0.707 },
      { type: 'lowpass', freq: 9500, q: 0.707 },
    ],
    gain: 1.6,
    gate: false,
  },
  drummer: {
    filters: [
      { type: 'highpass', freq: 160, q: 0.707 },
      { type: 'peaking', freq: 2800, q: 0.9, gain: 5 },
      { type: 'peaking', freq: 450, q: 1, gain: 3 },
    ],
    gain: 1.2,
    gate: true,
  },
  // Piano é uma classe só de IA (stem real); no fallback por bandas usa teclas/presença (250–4000 Hz)
  piano: {
    filters: [
      { type: 'highpass', freq: 250, q: 0.707 },
      { type: 'highpass', freq: 250, q: 0.707 },
      { type: 'lowpass', freq: 4000, q: 0.707 },
      { type: 'lowpass', freq: 4000, q: 0.707 },
    ],
    gain: 1.35,
    gate: false,
  },
};

export interface DecodedTrack {
  /** Mono 32 kHz — análise e playback padrão do jogo. */
  samples: Float32Array;
  duration: number;
  /** Estéreo 44,1 kHz — entrada do separador de instrumentos por IA (Demucs). */
  stereo: DecodedStereo | null;
}

/**
 * Decodifica qualquer arquivo de áudio do navegador. Mantém o estéreo em 44,1 kHz
 * (para o Demucs separar os instrumentos) e gera o mono 32 kHz do jogo.
 */
export async function decodeAudioFile(file: Blob): Promise<DecodedTrack> {
  const arrayBuffer = await file.arrayBuffer();
  let buffer: AudioBuffer;
  try {
    const offline = new OfflineAudioContext(2, 1, 44100);
    buffer = await offline.decodeAudioData(arrayBuffer);
  } catch {
    throw new Error('Não consegui decodificar esse arquivo. Use MP3, WAV ou OGG.');
  }
  const left = Float32Array.from(buffer.getChannelData(0));
  const right = buffer.numberOfChannels > 1 ? Float32Array.from(buffer.getChannelData(1)) : Float32Array.from(left);
  const sr = buffer.sampleRate;
  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) mono[i] = 0.5 * (left[i]! + right[i]!);
  const samples = sr === ANALYSIS_SAMPLE_RATE ? mono : resampleMono(mono, sr, ANALYSIS_SAMPLE_RATE);
  return {
    samples,
    duration: left.length / sr,
    stereo: { left, right, sampleRate: sr },
  };
}

export type SfxName =
  | 'shoot'
  | 'hit'
  | 'kill'
  | 'hurt'
  | 'dash'
  | 'jump'
  | 'relic'
  | 'gate'
  | 'enemyShoot'
  | 'swing'
  | 'blast'
  | 'stomp'
  | 'slam'
  | 'rush'
  | 'takeoff'
  | 'win'
  | 'lose';

/** Playback da música + SFX sintetizados, tudo num AudioContext (relógio mestre). */
export class AudioEngine {
  readonly ctx: AudioContext;
  private master: GainNode;
  private musicGain: GainNode;
  private sfxGain: GainNode;
  private source: { node: AudioBufferSourceNode; gain: GainNode } | null = null;
  private buffer: AudioBuffer | null = null;
  /** Stems de instrumento separados por IA (modo teste toca o stem da classe escolhida). */
  private stemBuffers: Partial<Record<ChannelId, AudioBuffer>> = {};
  /** Instante do contexto em que a música estaria em 0. Não muda ao trocar de fonte. */
  private startCtxTime = 0;
  private playing = false;
  duration = 0;
  private sfxBudget = 0;
  private looping = false;
  // cadeia de isolamento (modo teste): musicGain → filtros → gate → nível → master
  private isoFilters: BiquadFilterNode[] = [];
  private isoGate: GainNode;
  private isoLevel: GainNode;
  private isoMode: ChannelId | null = null;
  private isoGateTarget = 1;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    // Limitador SÓ nos efeitos: vários golpes juntos não viram susto de volume. A música vai direto
    // para a saída: o compressor sobe o volume uns 3 dB e achata os trechos altos.
    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 6;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.16;
    limiter.connect(this.master);
    this.master.connect(this.ctx.destination);
    this.musicGain = this.ctx.createGain();
    this.isoGate = this.ctx.createGain();
    this.isoGate.gain.value = 1;
    this.isoLevel = this.ctx.createGain();
    this.isoLevel.gain.value = 1;
    let node: AudioNode = this.musicGain;
    for (let i = 0; i < 4; i++) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'allpass';
      f.frequency.value = 1000;
      f.Q.value = 0.707;
      node.connect(f);
      node = f;
      this.isoFilters.push(f);
    }
    node.connect(this.isoGate);
    this.isoGate.connect(this.isoLevel);
    this.isoLevel.connect(this.master);
    this.sfxGain = this.ctx.createGain();
    this.sfxGain.connect(limiter);
    this.musicGain.gain.value = 0.85 * settings.music;
    this.sfxGain.gain.value = 0.5 * settings.sfx;
  }

  /** Aplica os volumes escolhidos pelo jogador. */
  applyVolumes(): void {
    const t = this.ctx.currentTime;
    this.musicGain.gain.setTargetAtTime(0.85 * settings.music, t, 0.03);
    this.sfxGain.gain.setTargetAtTime(0.5 * settings.sfx, t, 0.03);
  }

  /** Canal isolado no playback (null = música completa). */
  get isolation(): ChannelId | null {
    return this.isoMode;
  }

  get hasStems(): boolean {
    return Object.keys(this.stemBuffers).length > 0;
  }

  /** Registra (ou limpa) os stems mono por classe separados por IA (na taxa `sampleRate`). */
  loadStems(
    stems: Partial<Record<ChannelId, Float32Array>> | null,
    sampleRate = ANALYSIS_SAMPLE_RATE,
  ): void {
    this.stemBuffers = {};
    if (!stems) return;
    for (const c of Object.keys(stems) as ChannelId[]) {
      const data = stems[c];
      if (!data || data.length === 0) continue;
      const buf = this.ctx.createBuffer(1, data.length, sampleRate);
      buf.getChannelData(0).set(data);
      this.stemBuffers[c] = buf;
    }
  }

  private applyBandFilters(cls: ChannelId | null): void {
    const t = this.ctx.currentTime;
    const spec = cls ? ISO_BANDS[cls] : null;
    this.isoFilters.forEach((f, i) => {
      const fs = spec?.filters[i];
      f.type = fs ? fs.type : 'allpass';
      if (fs) {
        f.frequency.setTargetAtTime(fs.freq, t, 0.02);
        f.Q.setTargetAtTime(fs.q ?? 0.707, t, 0.02);
        f.gain.setTargetAtTime(fs.gain ?? 0, t, 0.02);
      }
    });
  }

  /**
   * Modo teste: deixa no playback só o som do canal/classe escolhido — as outras
   * classes somem. Com stems de IA, toca o stem real do instrumento (troca a fonte
   * mantendo a posição da música); se a música não tem esse stem, fica em silêncio.
   * Sem IA (demo/fallback), filtra o mix pelas bandas de frequência de cada classe.
   * `null` devolve o mix completo.
   */
  setIsolation(cls: ChannelId | null): void {
    if (cls === this.isoMode) return;
    this.isoMode = cls;
    const t = this.ctx.currentTime;
    if (this.hasStems) {
      // stems reais: filtros neutros e troca da fonte no ponto atual da música
      this.applyBandFilters(null);
      this.isoLevel.gain.setTargetAtTime(1, t, 0.02);
      this.setIsolationGate(1);
      if (this.playing) this.swapSource(0.02);
      return;
    }
    // fallback por frequência
    this.applyBandFilters(cls);
    this.isoLevel.gain.setTargetAtTime(cls ? ISO_BANDS[cls].gain : 1, t, 0.03);
    if (!cls || !ISO_BANDS[cls].gate) this.setIsolationGate(1);
  }

  /** Gate de transientes do Drummer (0..1): aberto nas batidas, fechado entre elas. */
  setIsolationGate(v: number): void {
    const target = Math.max(0, Math.min(1.2, v));
    if (Math.abs(target - this.isoGateTarget) < 0.004) return;
    this.isoGateTarget = target;
    this.isoGate.gain.setTargetAtTime(target, this.ctx.currentTime, 0.018);
  }

  get state(): AudioContextState {
    return this.ctx.state;
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') {
      try {
        await this.ctx.resume();
      } catch {
        /* aguarda um gesto do usuário */
      }
    }
  }

  async pause(): Promise<void> {
    if (this.ctx.state === 'running') {
      try {
        await this.ctx.suspend();
      } catch {
        /* ignore */
      }
    }
  }

  load(samples: Float32Array): void {
    this.stop();
    const buf = this.ctx.createBuffer(1, samples.length, ANALYSIS_SAMPLE_RATE);
    buf.getChannelData(0).set(samples);
    this.buffer = buf;
    this.duration = samples.length / ANALYSIS_SAMPLE_RATE;
  }

  /** O que deve soar agora: a música, o stem da classe isolada ou nada (stem que não existe). */
  private currentBuffer(): AudioBuffer | null {
    if (this.isoMode && this.hasStems) return this.stemBuffers[this.isoMode] ?? null;
    return this.buffer;
  }

  /**
   * Começa a tocar a fonte atual na posição que o relógio manda e apaga a anterior. As duas
   * trocam no MESMO instante agendado, com um cruzamento curto: sem estalo e sem sair do tempo.
   */
  private swapSource(fade: number): void {
    const when = this.ctx.currentTime + 0.02;
    this.fadeOut(when, fade);
    const buf = this.currentBuffer();
    if (!buf) return;
    const node = this.ctx.createBufferSource();
    node.buffer = buf;
    if (this.looping) {
      node.loop = true;
      node.loopStart = 0;
      node.loopEnd = this.duration;
    }
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + fade);
    node.connect(gain);
    gain.connect(this.musicGain);
    const pos = Math.max(0, when - this.startCtxTime);
    node.start(when, this.looping ? pos % this.duration : Math.min(this.duration, pos));
    this.source = { node, gain };
  }

  private begin(offset: number, loop: boolean): void {
    if (!this.buffer) return;
    this.looping = loop;
    this.playing = true;
    this.startCtxTime = this.ctx.currentTime + 0.02 - Math.max(0, Math.min(this.duration, offset));
    this.swapSource(0.12); // entrada suave: a música nunca começa num estouro
  }

  /** Toca a música carregada a partir de `offset` segundos (sem loop). */
  playFrom(offset = 0): void {
    this.begin(offset, false);
  }

  /**
   * Toca a música INTEIRA em loop (gapless), do início ao fim, sem cortar em trechos: a faixa
   * completa é a trilha e o relógio do mundo. Respeita o isolamento já escolhido, então o Modo
   * teste começa direto no stem, sem um instante de música cheia antes.
   */
  playLoopAll(): void {
    this.begin(0, this.duration > 0.08);
  }

  /** Atraso (s) entre o relógio do contexto e o que sai na caixa (fone Bluetooth passa de 0,1 s). */
  private get latency(): number {
    return Math.min(0.4, this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }

  /**
   * Posição do que está sendo OUVIDO agora, em segundos corridos (não volta a zero no loop).
   * É a entrada do MusicClock, que cuida do loop e dos passos.
   */
  get position(): number {
    if (!this.playing) return 0;
    const p = Math.max(0, this.ctx.currentTime - this.startCtxTime - this.latency);
    return this.looping ? p : Math.min(this.duration + 1, p);
  }

  private fadeOut(when: number, fade: number): void {
    const old = this.source;
    if (!old) return;
    this.source = null;
    old.gain.gain.cancelScheduledValues(when);
    old.gain.gain.setValueAtTime(1, when);
    old.gain.gain.linearRampToValueAtTime(0, when + fade);
    old.node.onended = () => old.gain.disconnect();
    try {
      old.node.stop(when + fade + 0.01);
    } catch {
      /* já parado */
    }
  }

  stop(): void {
    this.fadeOut(this.ctx.currentTime, 0.03);
    this.playing = false;
    this.buffer = null;
    this.duration = 0;
  }

  private tone(
    freq: number,
    dur: number,
    type: OscillatorType,
    gain: number,
    slideTo?: number,
  ): void {
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private noise(dur: number, gain: number, cutoff: number): void {
    const t = this.ctx.currentTime;
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfxGain);
    src.start(t);
  }

  playSfx(name: SfxName): void {
    if (this.ctx.state !== 'running') return;
    // Limita rajadas de SFX no mesmo instante
    this.sfxBudget++;
    if (this.sfxBudget > 4) return;
    queueMicrotask(() => {
      this.sfxBudget--;
    });
    switch (name) {
      case 'shoot':
        this.tone(760 + Math.random() * 120, 0.06, 'square', 0.028, 320);
        break;
      case 'hit':
        this.tone(240 + Math.random() * 60, 0.05, 'triangle', 0.05, 140);
        break;
      case 'kill':
        this.tone(300, 0.16, 'sawtooth', 0.055, 70);
        this.noise(0.12, 0.06, 1800);
        break;
      case 'hurt':
        this.tone(140, 0.22, 'sawtooth', 0.11, 55);
        break;
      case 'dash':
        this.tone(420, 0.12, 'sine', 0.07, 980);
        break;
      case 'jump':
        this.tone(340 + Math.random() * 40, 0.09, 'sine', 0.05, 620);
        break;
      case 'relic':
        [392, 523.25, 659.25, 987.77].forEach((f, i) => {
          setTimeout(() => {
            if (this.ctx.state === 'running') this.tone(f, 0.34, 'triangle', 0.075);
          }, i * 85);
        });
        break;
      case 'gate':
        this.tone(180, 0.1, 'square', 0.035, 120);
        break;
      case 'enemyShoot':
        this.tone(520, 0.09, 'triangle', 0.035, 240);
        break;
      case 'swing':
        this.noise(0.1, 0.06, 3200);
        this.tone(900, 0.08, 'triangle', 0.03, 320);
        break;
      case 'blast':
        this.tone(120, 0.34, 'sawtooth', 0.12, 38);
        this.tone(520, 0.2, 'triangle', 0.06, 70);
        this.noise(0.32, 0.11, 760);
        break;
      case 'stomp':
        this.tone(260, 0.14, 'triangle', 0.08, 620);
        this.noise(0.08, 0.04, 1200);
        break;
      case 'slam':
        this.tone(74, 0.3, 'sine', 0.17, 36);
        this.noise(0.2, 0.07, 420);
        break;
      case 'rush':
        this.noise(0.14, 0.04, 900);
        break;
      case 'takeoff':
        this.tone(160, 0.2, 'sawtooth', 0.05, 520);
        break;
      case 'win': {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          setTimeout(() => {
            if (this.ctx.state === 'running') this.tone(f, 0.28, 'triangle', 0.09);
          }, i * 110);
        });
        break;
      }
      case 'lose':
        this.tone(220, 0.5, 'sawtooth', 0.09, 55);
        break;
    }
  }
}
