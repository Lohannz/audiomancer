import type { DemucsBackend, DemucsInMsg, DemucsOutMsg, DemucsStage, DemucsStems } from './demucsTypes';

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
  /** Quanto a soma dos stems difere da música (dB, menor é melhor). */
  residualDb: number;
  backend: DemucsBackend;
}

export interface SeparationJob {
  promise: Promise<SeparationResult>;
  /** Cancela (termina o worker) — a promise não resolve depois do cancelamento. */
  cancel: () => void;
}

export function supportsWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

/** Uma tentativa = um worker novo: memória e GPU começam limpas depois de uma falha. */
function runOnce(
  backend: DemucsBackend,
  left: Float32Array,
  right: Float32Array,
  onProgress: (p: SeparationProgress) => void,
): SeparationJob {
  const worker = new Worker(new URL('./demucsWorker.ts', import.meta.url), { type: 'module' });
  const promise = new Promise<SeparationResult>((resolve, reject) => {
    worker.onmessage = (ev: MessageEvent<DemucsOutMsg>) => {
      const m = ev.data;
      if (m.type === 'progress') {
        onProgress({ stage: m.stage, value: m.value, detail: m.detail });
        return;
      }
      worker.terminate();
      if (m.type === 'done') {
        resolve({ stems: m.stems, sampleRate: m.sampleRate, elapsedMs: m.elapsedMs, residualDb: m.residualDb, backend });
      } else reject(new Error(m.message));
    };
    worker.onerror = (ev: ErrorEvent) => {
      worker.terminate();
      reject(new Error(ev.message || 'erro no worker de separação'));
    };
  });
  const msg: DemucsInMsg = { type: 'separate', backend, left, right };
  worker.postMessage(msg);
  return { promise, cancel: () => worker.terminate() };
}

const DEFAULT_PLAN: readonly DemucsBackend[] = ['webgpu', 'webgpu'];

/**
 * Separa a música (estéreo 44,1 kHz) num Web Worker. Se a GPU falhar, tenta só mais uma vez
 * (falha passageira de driver ou de memória) e depois rejeita: o jogo segue com a análise por
 * bandas. A CPU NUNCA entra sozinha: são ~20 minutos por música, e isso é decisão do jogador.
 */
export function separateStems(
  left: Float32Array,
  right: Float32Array,
  onProgress: (p: SeparationProgress) => void,
  plan: readonly DemucsBackend[] = DEFAULT_PLAN,
): SeparationJob {
  let cancelled = false;
  let current: SeparationJob | null = null;
  const promise = (async () => {
    let lastError: unknown = new Error('nenhum backend disponível');
    for (const backend of plan) {
      if (cancelled) break;
      try {
        current = runOnce(backend, left, right, onProgress);
        return await current.promise;
      } catch (err) {
        lastError = err;
        console.warn(`Demucs (${backend}) falhou:`, err);
        // sem rede não há o que repetir em outro backend
        if (err instanceof Error && /baixar|download|tamanho inesperado/.test(err.message)) break;
      }
    }
    throw lastError;
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      current?.cancel();
    },
  };
}
