import { afterEach, describe, expect, it, vi } from 'vitest';
import { separateStems } from '../src/ml/demucsClient';
import type { DemucsInMsg, DemucsOutMsg } from '../src/ml/demucsTypes';

/** Worker falso: anota o que recebeu e sempre responde erro. */
function fakeWorker(jobs: DemucsInMsg[]): void {
  vi.stubGlobal(
    'Worker',
    class {
      onmessage: ((ev: { data: DemucsOutMsg }) => void) | null = null;
      postMessage(msg: DemucsInMsg): void {
        jobs.push(msg);
        queueMicrotask(() => this.onmessage?.({ data: { type: 'error', message: 'falhou' } }));
      }
      terminate(): void {}
    },
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('tentativas de separação', () => {
  it('se a GPU falha, tenta mais uma vez e desiste: nunca cai sozinha na CPU (20 min por música)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const jobs: DemucsInMsg[] = [];
    fakeWorker(jobs);
    const x = new Float32Array(8);
    await expect(separateStems(x, x, () => undefined).promise).rejects.toThrow('falhou');
    expect(jobs.map((j) => j.backend)).toEqual(['webgpu', 'webgpu']);
  });

  it('a CPU só roda quando é pedida', async () => {
    const jobs: DemucsInMsg[] = [];
    fakeWorker(jobs);
    const x = new Float32Array(8);
    await expect(separateStems(x, x, () => undefined, ['wasm']).promise).rejects.toThrow('falhou');
    expect(jobs.map((j) => j.backend)).toEqual(['wasm']);
  });
});
