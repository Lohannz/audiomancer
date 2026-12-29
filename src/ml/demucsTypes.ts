/** Contrato de mensagens entre a página e o worker de separação (Demucs 6 stems). */

/** As 6 linhas que o modelo htdemucs_6s devolve (drums, bass, other, vocals, guitar, piano). */
export const DEMUCS_MODEL_KEYS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;

/** Stems que vão para o jogo: uma classe por stem (Piano incluído). */
export const DEMUCS_STEM_KEYS = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
export type DemucsStemKey = (typeof DEMUCS_STEM_KEYS)[number];
export type DemucsStems = Record<DemucsStemKey, Float32Array>;

/** Taxa dos stems (a mesma do modelo; o jogo toca/analisa direto nessa taxa, sem reamostrar). */
export const DEMUCS_SAMPLE_RATE = 44100;

export type DemucsStage = 'download' | 'compile' | 'separate';

/** Modelo ONNX (fp32, 6 stems) espelhado no Hugging Face - gratuito e aberto (Demucs MIT). */
export const DEMUCS_MODEL_URL =
  'https://huggingface.co/ichinaski/chordwave-models/resolve/08e4581e505a4654eb2636255f649117924ad262/onnx/htdemucs_6s_fp32.onnx';
export const DEMUCS_MODEL_BYTES = 116_221_488;

/**
 * Onde o modelo roda. A CPU (WASM) é bem mais lenta e só é usada quando o
 * jogador pede explicitamente (botão IA na biblioteca); nunca há troca
 * automática de WebGPU para CPU.
 */
export type DemucsBackend = 'webgpu' | 'wasm';

export interface DemucsSeparateMsg {
  type: 'separate';
  backend: DemucsBackend;
  /** Áudio estéreo original a 44,1 kHz; buffers podem ser transferidos para o worker. */
  left: Float32Array;
  right: Float32Array;
}

export type DemucsInMsg = DemucsSeparateMsg;

export type DemucsOutMsg =
  | { type: 'progress'; stage: DemucsStage; value: number; detail: string }
  | {
      type: 'done';
      stems: DemucsStems;
      sampleRate: number;
      elapsedMs: number;
      /** Resíduo da soma dos stems em relação à música (dB; métrica de diagnóstico). */
      residualDb: number;
      /** Avisos não fatais de qualidade (resíduo alto, saturação). */
      warnings: string[];
    }
  | { type: 'error'; message: string };
