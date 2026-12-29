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
  /** Quanto a soma dos stems difere da música (dB; métrica de diagnóstico). */
  residualDb: number;
  /** Avisos não fatais de qualidade (resíduo alto, saturação). */
  warnings: string[];
  backend: DemucsBackend;
}

export interface SeparationJob {
  promise: Promise<SeparationResult>;
  /** Cancela (termina o worker) - a promise não resolve depois do cancelamento. */
  cancel: () => void;
}

export interface SeparationOptions {
  /** Força um backend específico (ignorado se `plan` vier preenchido). */
  backend?: DemucsBackend;
  /** Permite CPU (WASM) quando nenhum backend é especificado. Precisa ser explícito. */
  allowCpu?: boolean;
  /** Ordem explícita de tentativas (cada uma em um worker novo). */
  plan?: readonly DemucsBackend[];
}

/** Teste síncrono: o navegador expõe `navigator.gpu`. Pode dar falso positivo sem adaptador. */
export function supportsWebGpu(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator;
}

let webGpuProbe: Promise<boolean> | null = null;

/** Teste real: pede um adaptador WebGPU (uma vez; o resultado fica em cache). */
export function detectWebGpu(): Promise<boolean> {
  if (webGpuProbe) return webGpuProbe;
  webGpuProbe = (async () => {
    const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
      | (Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } })
      | undefined;
    if (!nav?.gpu || typeof nav.gpu.requestAdapter !== 'function') return false;
    try {
      return !!(await nav.gpu.requestAdapter());
    } catch {
      return false;
    }
  })();
  return webGpuProbe;
}

/** Uma tentativa = um worker novo: memória e GPU começam limpas depois de uma falha. */
function runOnce(
  backend: DemucsBackend,
  left: Float32Array,
  right: Float32Array,
  onProgress: (p: SeparationProgress) => void,
): SeparationJob {
  const worker = new Worker(new URL('./demucsWorker.ts', import.meta.url), { type: 'module' });
  let settled = false;
  const promise = new Promise<SeparationResult>((resolve, reject) => {
    worker.onmessage = (ev: MessageEvent<DemucsOutMsg>) => {
      const m = ev.data;
      if (m.type === 'progress') {
        onProgress({ stage: m.stage, value: m.value, detail: m.detail });
        return;
      }
      if (settled) return;
      settled = true;
      worker.terminate();
      if (m.type === 'done') {
        resolve({
          stems: m.stems,
          sampleRate: m.sampleRate,
          elapsedMs: m.elapsedMs,
          residualDb: m.residualDb,
          warnings: m.warnings,
          backend,
        });
      } else reject(new Error(m.message));
    };
    worker.onerror = (ev: ErrorEvent) => {
      if (settled) return;
      settled = true;
      worker.terminate();
      reject(new Error(ev.message || 'erro no worker de separação'));
    };
  });
  const msg: DemucsInMsg = { type: 'separate', backend, left, right };
  // os buffers são transferidos (sem cópia); o worker fica com eles
  worker.postMessage(msg, [left.buffer, right.buffer]);
  return {
    promise,
    cancel: () => {
      if (settled) return;
      settled = true;
      worker.terminate();
    },
  };
}

/**
 * Separa a música (estéreo 44,1 kHz) num Web Worker. `left`/`right` são
 * transferidos para o worker (não use depois). Sem plano explícito, roda só em
 * WebGPU; CPU (WASM) só com `allowCpu`/`plan` explícito — nunca há troca
 * automática de WebGPU para CPU.
 */
export function separateStems(
  left: Float32Array,
  right: Float32Array,
  onProgress: (p: SeparationProgress) => void,
  opts: SeparationOptions = {},
): SeparationJob {
  let plan = opts.plan ? [...opts.plan] : opts.backend ? [opts.backend] : supportsWebGpu() ? (['webgpu'] as DemucsBackend[]) : opts.allowCpu ? (['wasm'] as DemucsBackend[]) : [];
  if (plan.length === 0) {
    return {
      promise: Promise.reject(new Error('WebGPU não está disponível neste navegador')),
      cancel: () => undefined,
    };
  }
  let cancelled = false;
  let current: SeparationJob | null = null;
  const promise = (async () => {
    let lastError: unknown = new Error('nenhum backend disponível');
    for (let i = 0; i < plan.length; i++) {
      if (cancelled) break;
      const backend = plan[i]!;
      // o worker transfere os buffers; com mais de uma tentativa, clona para a próxima
      const last = i === plan.length - 1;
      const l = last ? left : left.slice();
      const r = last ? right : right.slice();
      try {
        current = runOnce(backend, l, r, onProgress);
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
