import type { DemucsInMsg, DemucsOutMsg, DemucsStage, DemucsStems } from './demucsTypes';

export interface SeparationProgress {
  stage: DemucsStage;
  value: number;
  detail: string;
}

export interface SeparationResult {
  stems: DemucsStems;
  /** Taxa dos stems devolvidos (44,1 kHz, a do modelo). */
  sampleRate: number;
  elapsedMs: number;
}

export interface SeparationJob {
  promise: Promise<SeparationResult>;
  /** Cancela (termina o worker) — a promise não resolve depois do cancelamento. */
  cancel: () => void;
}

/** A separação por IA roda em WebGPU (Chrome/Edge recentes; o fallback é a análise por bandas). */
export function supportsWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/**
 * Inicia a separação em um Web Worker. `left`/`right` (estéreo 44,1 kHz) são
 * transferidos para o worker (não use depois). Devolve stems mono na taxa `outRate`.
 */
export function separateStems(
  left: Float32Array,
  right: Float32Array,
  onProgress: (p: SeparationProgress) => void,
): SeparationJob {
  const worker = new Worker(new URL('./demucsWorker.ts', import.meta.url), { type: 'module' });
  let settled = false;
  const promise = new Promise<SeparationResult>((resolve, reject) => {
    worker.onmessage = (ev: MessageEvent<DemucsOutMsg>) => {
      const m = ev.data;
      if (m.type === 'progress') onProgress({ stage: m.stage, value: m.value, detail: m.detail });
      else if (m.type === 'done') {
        if (settled) return;
        settled = true;
        worker.terminate();
        resolve({ stems: m.stems, sampleRate: m.sampleRate, elapsedMs: m.elapsedMs });
      } else if (m.type === 'error') {
        if (settled) return;
        settled = true;
        worker.terminate();
        reject(new Error(m.message));
      }
    };
    worker.onerror = (ev: ErrorEvent) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error(ev.message || 'erro no worker de separação'));
    };
  });
  const msg: DemucsInMsg = { type: 'separate', left, right };
  worker.postMessage(msg, [left.buffer, right.buffer]);
  const cancel = () => {
    if (settled) return;
    settled = true;
    worker.terminate();
  };
  return { promise, cancel };
}
