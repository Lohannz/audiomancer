import { analyzeAudio } from '../core/analysis';
import { timelineFromStems, type StemMap } from '../core/stemAnalysis';
import type { Timeline } from '../core/types';

export type AnalysisJob =
  | { kind: 'mix'; samples: Float32Array; rate: number }
  | { kind: 'stems'; base: Timeline; samples: Float32Array; stems: StemMap; rate: number; stemRate: number };

export type AnalysisReply = { timeline: Timeline } | { error: string };

export function runJob(job: AnalysisJob): Timeline {
  return job.kind === 'mix'
    ? analyzeAudio(job.samples, job.rate)
    : timelineFromStems(job.base, job.samples, job.stems, job.rate, job.stemRate);
}

/**
 * Lê a música fora da thread da página, para a tela de progresso não congelar em faixas longas.
 * Se o worker não puder rodar, faz a mesma conta aqui: trava um pouco, mas o jogo abre.
 */
export async function analyze(job: AnalysisJob): Promise<Timeline> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return runJob(job);
  }
  try {
    return await new Promise<Timeline>((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<AnalysisReply>) => {
        if ('timeline' in ev.data) resolve(ev.data.timeline);
        else reject(new Error(ev.data.error));
      };
      worker.onerror = (ev) => reject(new Error(ev.message || 'worker de análise falhou'));
      worker.postMessage(job); // copia as amostras: o jogo ainda precisa delas para tocar
    });
  } catch (err) {
    console.warn('Análise no worker falhou, refazendo na página:', err);
    return runJob(job);
  } finally {
    worker.terminate();
  }
}
