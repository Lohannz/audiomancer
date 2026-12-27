/**
 * Separação de instrumentos no navegador (Web Worker): Demucs v4 htdemucs_6s
 * (drums, bass, other, vocals, guitar, piano) rodando em WebGPU via ONNX Runtime Web.
 *
 * - Modelo: export ONNX público do projeto ChordWave (MIT), espelhado no Hugging Face;
 *   baixado uma vez (~116 MB) e guardado no Cache Storage — o áudio NUNCA sai da máquina.
 * - DSP (STFT/iSTFT do ramo espectral): src/ml/demucsDsp.ts + src/ml/fft.ts, de ChordWave (MIT).
 * - Saída: um stem mono por instrumento, reamostrado para a taxa do jogo (32 kHz).
 */
import * as ort from 'onnxruntime-web/webgpu';
import { createDemucsDsp, DEMUCS_SEGMENT_SAMPLES, DEMUCS_SPEC_BINS, DEMUCS_SPEC_FRAMES } from './demucsDsp';
import {
  DEMUCS_MODEL_BYTES,
  DEMUCS_MODEL_KEYS,
  DEMUCS_MODEL_URL,
  DEMUCS_SAMPLE_RATE,
  type DemucsInMsg,
  type DemucsOutMsg,
  type DemucsStems,
} from './demucsTypes';

interface WorkerCtx {
  postMessage(msg: DemucsOutMsg, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<DemucsInMsg>) => void) | null;
}
const ctx = self as unknown as WorkerCtx;

const DEMUCS_SR = DEMUCS_SAMPLE_RATE;
const L = DEMUCS_SEGMENT_SAMPLES;
const STRIDE = Math.floor(L * 0.75);
const MODEL_CACHE = 'audiomancer-models-v1';

function post(msg: DemucsOutMsg, transfer: Transferable[] = []): void {
  if (transfer.length > 0) ctx.postMessage(msg, transfer);
  else ctx.postMessage(msg);
}

function progress(stage: 'download' | 'compile' | 'separate', value: number, detail: string): void {
  post({ type: 'progress', stage, value, detail });
}

// ---------- modelo ----------

let sessionPromise: Promise<ort.InferenceSession> | null = null;

async function fetchModelBytes(onProgress: (v: number) => void): Promise<Uint8Array> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE);
      const hit = await cache.match(DEMUCS_MODEL_URL);
      if (hit) {
        onProgress(1);
        return new Uint8Array(await hit.arrayBuffer());
      }
    }
  } catch {
    /* Cache Storage indisponível: segue baixando */
  }
  const res = await fetch(DEMUCS_MODEL_URL);
  if (!res.ok) throw new Error(`falha ao baixar o modelo de IA (${res.status})`);
  const total = Number(res.headers.get('content-length')) || DEMUCS_MODEL_BYTES;
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        loaded += value.length;
        onProgress(Math.min(1, loaded / total));
      }
    }
  } else {
    const all = new Uint8Array(await res.arrayBuffer());
    chunks.push(all);
    loaded = all.length;
    onProgress(1);
  }
  const bytes = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.length;
  }
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(MODEL_CACHE);
      await cache.put(
        DEMUCS_MODEL_URL,
        new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }),
      );
    }
  } catch {
    /* sem cache: baixa de novo na próxima */
  }
  return bytes;
}

function hasWebGpu(): boolean {
  const nav = navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown | null> } };
  return !!nav.gpu;
}

function getSession(): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      if (!hasWebGpu()) throw new Error('WebGPU não está disponível neste navegador');
      // wasm + glue do ONNX Runtime servidos pela própria origem (public/ort)
      ort.env.wasm.wasmPaths = {
        mjs: '/ort/ort-wasm-simd-threaded.asyncify.mjs',
        wasm: '/ort/ort-wasm-simd-threaded.asyncify.wasm',
      };
      progress('download', 0, 'Preparando o modelo de IA…');
      const bytes = await fetchModelBytes((v) =>
        progress(
          'download',
          v,
          `Baixando o modelo Demucs (${Math.round((v * DEMUCS_MODEL_BYTES) / 1e6)} / ${Math.round(
            DEMUCS_MODEL_BYTES / 1e6,
          )} MB — só na primeira vez)…`,
        ),
      );
      progress('compile', 0.2, 'Compilando o Demucs na GPU…');
      return ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu'],
        graphOptimizationLevel: 'basic',
        preferredOutputLocation: 'cpu',
      });
    })();
    sessionPromise.catch(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

// ---------- separação ----------

function triangularWeight(length: number): Float32Array {
  const half = length >> 1;
  const w = new Float32Array(length);
  for (let i = 0; i < length; i++) w[i] = (i < half ? i + 1 : length - i) / half;
  return w;
}

function disposeValue(v: unknown): void {
  const t = v as { dispose?: () => void };
  if (t && typeof t.dispose === 'function') t.dispose();
}

async function separate(msg: DemucsInMsg): Promise<void> {
  const t0 = performance.now();
  const session = await getSession();

  const n = Math.min(msg.left.length, msg.right.length);
  const left = msg.left.length === n ? msg.left : msg.left.slice(0, n);
  const right = msg.right.length === n ? msg.right : msg.right.slice(0, n);

  // normalização por faixa (média/desvio do mono), como demucs/api.py
  let mean = 0;
  for (let i = 0; i < n; i++) mean += (left[i]! + right[i]!) * 0.5;
  mean /= Math.max(1, n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (left[i]! + right[i]!) * 0.5 - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / Math.max(1, n - 1)) + 1e-8;
  for (let i = 0; i < n; i++) {
    left[i] = (left[i]! - mean) / std;
    right[i] = (right[i]! - mean) / std;
  }

  const dsp = createDemucsDsp(6);
  const offsets: number[] = [];
  for (let off = 0; off < n; off += STRIDE) offsets.push(off);
  const weight = triangularWeight(L);
  const stemsMono = DEMUCS_MODEL_KEYS.map(() => new Float32Array(n));
  const totalWeight = new Float32Array(n);
  const segL = new Float32Array(L);
  const segR = new Float32Array(L);
  const stemL = new Float32Array(L);
  const stemR = new Float32Array(L);

  for (let idx = 0; idx < offsets.length; idx++) {
    const offset = offsets[idx]!;
    progress('separate', idx / offsets.length, `Separando instrumentos… ${idx + 1}/${offsets.length}`);
    const length = Math.min(n - offset, L);
    const lead = (L - length) >> 1;
    const start = offset - lead;
    const lo = Math.max(0, start);
    const hi = Math.min(n, start + L);
    segL.fill(0);
    segR.fill(0);
    segL.set(left.subarray(lo, hi), lo - start);
    segR.set(right.subarray(lo, hi), lo - start);

    const { mix, spec } = dsp.prepare(segL, segR);
    const feeds = {
      mix: new ort.Tensor('float32', mix, [1, 2, L]),
      spec: new ort.Tensor('float32', spec, [1, 4, DEMUCS_SPEC_BINS, DEMUCS_SPEC_FRAMES]),
    };
    const results = await session.run(feeds);
    disposeValue(feeds.mix);
    disposeValue(feeds.spec);
    try {
      const stemsTimeT = results.stems_time as ort.Tensor;
      const stemsSpecT = results.stems_spec as ort.Tensor;
      const stemsTime = (await stemsTimeT.getData()) as Float32Array;
      const stemsSpec = (await stemsSpecT.getData()) as Float32Array;
      for (let s = 0; s < DEMUCS_MODEL_KEYS.length; s++) {
        stemL.set(stemsTime.subarray(2 * s * L, (2 * s + 1) * L));
        stemR.set(stemsTime.subarray((2 * s + 1) * L, (2 * s + 2) * L));
        dsp.addSpectralStem(stemsSpec, s, stemL, stemR);
        const dst = stemsMono[s]!;
        for (let i = 0; i < length; i++) {
          dst[offset + i]! += weight[i]! * 0.5 * (stemL[lead + i]! + stemR[lead + i]!);
        }
      }
      for (let i = 0; i < length; i++) totalWeight[offset + i]! += weight[i]!;
    } finally {
      for (const key of Object.keys(results)) disposeValue(results[key]);
    }
    // respira entre chunks (progresso/GC)
    await new Promise((r) => setTimeout(r, 0));
  }

  // desnormaliza cada stem (média/desvio da faixa)
  for (let s = 0; s < DEMUCS_MODEL_KEYS.length; s++) {
    const src = stemsMono[s]!;
    for (let i = 0; i < n; i++) {
      const w = totalWeight[i]!;
      src[i] = w > 1e-6 ? (src[i]! * std) / w + mean : 0;
    }
  }
  // uma classe por stem: drums, bass, other, vocals, guitar, piano
  const stems: DemucsStems = {
    drums: stemsMono[0]!,
    bass: stemsMono[1]!,
    other: stemsMono[2]!,
    vocals: stemsMono[3]!,
    guitar: stemsMono[4]!,
    piano: stemsMono[5]!,
  };
  const transfer = [
    stems.drums.buffer,
    stems.bass.buffer,
    stems.other.buffer,
    stems.vocals.buffer,
    stems.guitar.buffer,
    stems.piano.buffer,
  ];
  post(
    { type: 'done', stems, sampleRate: DEMUCS_SR, elapsedMs: Math.round(performance.now() - t0) },
    transfer as Transferable[],
  );
}

ctx.onmessage = (ev: MessageEvent<DemucsInMsg>) => {
  const msg = ev.data;
  if (msg.type !== 'separate') return;
  separate(msg).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    post({ type: 'error', message });
  });
};
