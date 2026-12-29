export const CHANNEL_IDS = ['drummer', 'basser', 'guiter', 'synth', 'vox', 'piano'] as const;
export type ChannelId = (typeof CHANNEL_IDS)[number];

export const CHANNEL_LABEL: Record<ChannelId, string> = {
  drummer: 'Drummer',
  basser: 'Basser',
  guiter: 'Guiter',
  synth: 'Synth',
  vox: 'Vocal',
  piano: 'Piano',
};

export interface Frame {
  /** Energia geral (RMS normalizado, suavizado) 0..1 */
  energy: number;
  /** Brilho espectral normalizado 0..1 */
  centroid: number;
  /** Intensidade do canal 0..1 (o quanto o "instrumento" está soando) */
  intensity: Record<ChannelId, number>;
  /** Força de onset do canal no frame 0..1 */
  onset: Record<ChannelId, number>;
  /** Canal ativo (com histerese) */
  active: Record<ChannelId, boolean>;
}

export type SectionLabel = 'respiro' | 'pulso' | 'ataque' | 'climax';

export interface Section {
  start: number;
  end: number;
  label: SectionLabel;
  /** Energia média da seção 0..1 */
  energy: number;
  /** Mix médio dos canais na seção (soma ~1) */
  mix: Record<ChannelId, number>;
}

/** Grade rítmica estimada da faixa. */
export interface Tempo {
  bpm: number;
  /** Instante (s) do primeiro tempo da grade. */
  offset: number;
  /** 0..1: quão periódica é a música. */
  confidence: number;
}

export interface Timeline {
  /** Frames por segundo da análise */
  fps: number;
  duration: number;
  frames: Frame[];
  sections: Section[];
  /**
   * Batidas de cada canal com tempo exato (o frame só tem 16 ms de resolução).
   * Ausente em timelines montadas à mão: aí as batidas saem dos onsets dos frames.
   */
  beats?: Record<ChannelId, { t: number; strength: number }[]>;
  tempo?: Tempo | null;
}

export interface InputState {
  moveX: number;
  moveY: number;
  aimX: number;
  aimY: number;
  shoot: boolean;
  dash: boolean;
}

export const EMPTY_INPUT: InputState = {
  moveX: 0,
  moveY: 0,
  aimX: 0,
  aimY: 0,
  shoot: false,
  dash: false,
};
