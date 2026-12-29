import { analyzeAudio } from '../core/analysis';
import { detectOnsets, type RawOnset } from '../core/onsets';
import { CHANNEL_STEMS, timelineFromStems, type StemMap } from '../core/stemAnalysis';
import { CHANNEL_IDS, type ChannelId, type Timeline } from '../core/types';

/** Um pedaço da leitura que cabe num worker. */
export type AnalysisJob =
  | { kind: 'mix'; samples: Float32Array; rate: number; bands: boolean }
  | { kind: 'onsets'; samples: Float32Array; rate: number; channel: ChannelId };

export type AnalysisReply = { result: Timeline | RawOnset[] } | { error: string };

export function runJob(job: AnalysisJob): Timeline | RawOnset[] {
  return job.kind === 'mix'
    ? analyzeAudio(job.samples, job.rate, undefined, job.bands)
    : detectOnsets(job.samples, job.rate, job.channel);
}

/** Roda fora da thread da página; se o worker não puder rodar, faz a mesma conta aqui. */
async function run(job: AnalysisJob): Promise<Timeline | RawOnset[]> {
  let worker: Worker;
  try {
    worker = new Worker(new URL('./analysisWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    return runJob(job);
  }
  try {
    return await new Promise<Timeline | RawOnset[]>((resolve, reject) => {
      worker.onmessage = (ev: MessageEvent<AnalysisReply>) => {
        if ('result' in ev.data) resolve(ev.data.result);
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

/** Lê a música sem stems: canais por faixa de frequência. */
export async function analyzeMix(samples: Float32Array, rate: number): Promise<Timeline> {
  return (await run({ kind: 'mix', samples, rate, bands: true })) as Timeline;
}

/** Lê a música com stems, um worker por instrumento: abrir da biblioteca cai de ~5 s para ~2 s. */
export async function analyzeStems(
  samples: Float32Array,
  rate: number,
  stems: StemMap,
  stemRate: number,
): Promise<Timeline> {
  const ready: Partial<Record<ChannelId, RawOnset[]>> = {};
  const base = run({ kind: 'mix', samples, rate, bands: false });
  const parts = CHANNEL_IDS.map(async (channel) => {
    const x = stems[CHANNEL_STEMS[channel][0]!];
    if (x && x.length > 0) ready[channel] = (await run({ kind: 'onsets', samples: x, rate: stemRate, channel })) as RawOnset[];
  });
  await Promise.all([base, ...parts]);
  return timelineFromStems((await base) as Timeline, samples, stems, rate, stemRate, ready);
}
