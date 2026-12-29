/**
 * Separação de instrumentos no navegador (Web Worker): Demucs v4 htdemucs_6s
 * (drums, bass, other, vocals, guitar, piano) via ONNX Runtime Web, em WebGPU
 * ou, quando o jogador pede, na CPU (WASM).
 *
 * - Modelo: export ONNX público do projeto ChordWave (MIT), espelhado no Hugging Face;
 *   baixado uma vez (~116 MB) e guardado no Cache Storage - o áudio NUNCA sai da máquina.
 * - DSP (STFT/iSTFT do ramo espectral): src/ml/demucsDsp.ts + src/ml/fft.ts, de ChordWave (MIT).
 * - Saída: um stem mono por instrumento a 44,1 kHz; defeitos duros (NaN, mudo,
 *   buraco, duração errada) viram erro; resíduo/clipping só geram avisos.
 */
import * as ort from 'onnxruntime-web/webgpu';
import { createDemucsDsp, DEMUCS_SEGMENT_SAMPLES, DEMUCS_SPEC_BINS, DEMUCS_SPEC_FRAMES } from './demucsDsp';
import {
  DEMUCS_MODEL_BYTES,
  DEMUCS_MODEL_KEYS,
  DEMUCS_MODEL_URL,
  DEMUCS_SAMPLE_RATE,
  type DemucsBackend,
  type DemucsInMsg,
  type DemucsOutMsg,
  type DemucsStems,
} from './demucsTypes';
import { allFinite, checkStems } from './stemCheck';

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

/** Sem receber nada por este tempo, a conexão morreu: melhor tentar de novo que ficar em 43%. */
const STALL_MS = 25_000;
const DOWNLOAD_ATTEMPTS = 3;

/** A URL aponta para uma revisão fixa, então o tamanho é exato: diferente disso é arquivo truncado. */
function isWholeModel(bytes: Uint8Array): boolean {
  return bytes.length === DEMUCS_MODEL_BYTES;
}

async function modelCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(MODEL_CACHE);
  } catch {
    return null; // Cache Storage indisponível: baixa toda vez
  }
}

async function readCachedModel(): Promise<Uint8Array | null> {
  try {
    const cache = await modelCache();
    const hit = await cache?.match(DEMUCS_MODEL_URL);
    if (!cache || !hit) return null;
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (isWholeModel(bytes)) return bytes;
    await cache.delete(DEMUCS_MODEL_URL);
  } catch {
    /* cache ilegível: baixa de novo */
  }
  return null;
}

async function downloadModel(onProgress: (v: number) => void): Promise<Uint8Array> {
  const abort = new AbortController();
  let timer = setTimeout(() => abort.abort(), STALL_MS);
  const alive = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), STALL_MS);
  };
  try {
    const res = await fetch(DEMUCS_MODEL_URL, { signal: abort.signal });
    if (!res.ok) throw new Error(`falha ao baixar o modelo de IA (${res.status})`);
    // escreve direto no destino: juntar pedaços depois dobraria os 116 MB na memória
    const bytes = new Uint8Array(DEMUCS_MODEL_BYTES);
    let loaded = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        if (loaded + value.length > bytes.length) throw new Error('o modelo de IA veio com tamanho inesperado');
        bytes.set(value, loaded);
        loaded += value.length;
        onProgress(loaded / DEMUCS_MODEL_BYTES);
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > bytes.length) throw new Error('o modelo de IA veio com tamanho inesperado');
      bytes.set(all, 0);
      loaded = all.length;
      onProgress(loaded / DEMUCS_MODEL_BYTES);
    }
    if (loaded !== DEMUCS_MODEL_BYTES) throw new Error('o download do modelo de IA veio incompleto');
    return bytes;
  } catch (err) {
    if (abort.signal.aborted) throw new Error('o download do modelo de IA parou de responder');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchModelBytes(onProgress: (v: number) => void): Promise<Uint8Array> {
  const cached = await readCachedModel();
  if (cached) {
    onProgress(1);
    return cached;
  }
  let lastError: unknown = null;
  for (let i = 0; i < DOWNLOAD_ATTEMPTS; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, 1000 * i));
    try {
      const bytes = await downloadModel(onProgress);
      try {
        const body = new Response(bytes as BlobPart, { headers: { 'Content-Type': 'application/octet-stream' } });
        await (await modelCache())?.put(DEMUCS_MODEL_URL, body);
      } catch {
        /* sem espaço para o cache: baixa de novo na próxima */
      }
      return bytes;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('falha ao baixar o modelo de IA');
}

async function hasWebGpuAdapter(): Promise<boolean> {
  const nav = navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } };
  if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') return false;
  try {
    return !!(await nav.gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function createSession(backend: DemucsBackend): Promise<ort.InferenceSession> {
  if (backend === 'webgpu' && !(await hasWebGpuAdapter())) {
    throw new Error('WebGPU não está disponível neste navegador');
  }
  // wasm + glue do ONNX Runtime servidos pela própria origem (public/ort)
  ort.env.wasm.wasmPaths = {
    mjs: '/ort/ort-wasm-simd-threaded.asyncify.mjs',
    wasm: '/ort/ort-wasm-simd-threaded.asyncify.wasm',
  };
  progress('download', 0, 'Preparando o modelo de IA.');
  const totalMb = Math.round(DEMUCS_MODEL_BYTES / 1e6);
  const bytes = await fetchModelBytes((v) =>
    progress('download', v, `Baixando o modelo Demucs (${Math.round(v * totalMb)} / ${totalMb} MB - só na primeira vez).`),
  );
  progress('compile', 0.2, backend === 'webgpu' ? 'Compilando o Demucs na GPU.' : 'Preparando o Demucs na CPU.');
  return ort.InferenceSession.create(bytes, {
    executionProviders: [backend],
    graphOptimizationLevel: backend === 'webgpu' ? 'basic' : 'all',
    preferredOutputLocation: 'cpu',
  });
}

// ---------- separação ----------

function triangularWeight(length: number): Float32Array {
  const half = length >> 1;
  const w = new Float32Array(length);
  for (let i = 0; i < length; i++) w[i] = (i < half ? i + 1 : length - i) / half;
  return w;
}

function fmtLeft(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}

function disposeValue(v: unknown): void {
  const t = v as { dispose?: () => void };
  if (t && typeof t.dispose === 'function') t.dispose();
}

async function separate(msg: DemucsInMsg): Promise<void> {
  const t0 = performance.now();
  const session = await createSession(msg.backend);

  const n = Math.min(msg.left.length, msg.right.length);
  const left = msg.left.length === n ? msg.left : msg.left.slice(0, n);
  const right = msg.right.length === n ? msg.right : msg.right.slice(0, n);

  // normalização por faixa (média/desvio do mono), como demucs/api.py
  const mono = new Float32Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const m = 0.5 * (left[i]! + right[i]!);
    mono[i] = m;
    mean += m;
  }
  mean /= Math.max(1, n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = mono[i]! - mean;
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

  const runStart = performance.now();
  for (let idx = 0; idx < offsets.length; idx++) {
    const offset = offsets[idx]!;
    const spent = performance.now() - runStart;
    const eta = idx > 0 ? ` · faltam ~${fmtLeft((spent / idx) * (offsets.length - idx))}` : '';
    const where = msg.backend === 'wasm' ? ' na CPU (mais lento)' : '';
    progress('separate', idx / offsets.length, `Separando instrumentos${where}. ${idx + 1}/${offsets.length}${eta}`);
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
      // falha cedo: não adianta gastar a música inteira se a GPU já está devolvendo lixo
      if (!allFinite(stemsTime) || !allFinite(stemsSpec)) throw new Error('a IA devolveu valores inválidos');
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

  // desnormaliza só pelo desvio. Somar a média (o DC da faixa) em cada um dos 6 stems, como faz a
  // referência em Python, deixaria seis vezes o DC original na soma.
  for (let s = 0; s < DEMUCS_MODEL_KEYS.length; s++) {
    const src = stemsMono[s]!;
    for (let i = 0; i < n; i++) {
      const w = totalWeight[i]!;
      src[i] = w > 1e-6 ? (src[i]! * std) / w : 0;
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
  progress('separate', 1, 'Conferindo o resultado.');
  for (let i = 0; i < n; i++) mono[i] = mono[i]! - mean;
  const health = checkStems(mono, stems);
  if (!health.ok) throw new Error(health.reason ?? 'saída inválida');

  const transfer = [
    stems.drums.buffer,
    stems.bass.buffer,
    stems.other.buffer,
    stems.vocals.buffer,
    stems.guitar.buffer,
    stems.piano.buffer,
  ];
  post(
    {
      type: 'done',
      stems,
      sampleRate: DEMUCS_SR,
      elapsedMs: Math.round(performance.now() - t0),
      residualDb: Number.isFinite(health.residualDb) ? Math.round(health.residualDb * 10) / 10 : health.residualDb,
      warnings: health.warnings,
    },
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
