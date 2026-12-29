import { ANALYSIS_SAMPLE_RATE } from '../core/analysis';
import { STEM_SAMPLE_RATE, type StemKey, type StemMap } from '../core/stemAnalysis';
import { resampleMono } from '../ml/fft';
import { checkStems } from '../ml/stemCheck';

/**
 * Biblioteca local de músicas (IndexedDB): guarda a faixa (mono 32 kHz) e os
 * stems separados por IA (mono 44,1 kHz) em PCM 16 bits, para tocar de novo sem
 * decodificar nem rodar o Demucs outra vez. Tudo fica no navegador do usuário.
 *
 * COMPATIBILIDADE: só o áudio é guardado, nunca o resultado da análise, então toda música
 * salva é relida com a análise atual ao abrir. Os campos novos são opcionais e o banco continua
 * na versão 1: o que já estava salvo abre igual, e uma versão antiga do jogo ainda lê tudo.
 */

const DB_NAME = 'audiomancer-library';
const DB_VERSION = 1;
const META_STORE = 'meta';
const AUDIO_STORE = 'audio';
const STEM_KEYS: readonly StemKey[] = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'];

export interface LibraryMeta {
  id: string;
  name: string;
  duration: number;
  savedAt: number;
  /** Seed base da run (a mesma música gera o mesmo mundo). */
  seed: number;
  /** Tem os 6 stems separados por IA? */
  hasStems: boolean;
  /** Tamanho aproximado guardado no navegador (bytes). */
  bytes: number;
  /** Versão da conferência em que os stems passaram; ausente = salvos antes de ela existir. */
  stemsChecked?: number;
  /** O arquivo original está guardado: dá para separar de novo em estéreo, sem perder qualidade. */
  hasFile?: boolean;
  /** A separação foi pulada ou falhou: não insiste sozinha, espera o jogador pedir. */
  aiSkipped?: boolean;
}

/** Aumente se a conferência (stemCheck.ts) mudar: os stems salvos são conferidos de novo. */
const STEMS_CHECK_VERSION = 1;

interface AudioBlob {
  id: string;
  /** Mono 32 kHz em PCM 16 bits. */
  samples: ArrayBuffer;
  /** Stems mono 44,1 kHz em PCM 16 bits, por instrumento. */
  stems: Partial<Record<StemKey, ArrayBuffer>> | null;
  /** Ganho aplicado antes de gravar (stem isolado pode passar de 1 e seria cortado); ausente = 1. */
  gains?: Partial<Record<StemKey, number>>;
  /** Arquivo original. `samples` é mono a 32 kHz e não serve para separar: o resultado sai pior. */
  file?: Blob;
}

export interface LoadedTrack {
  meta: LibraryMeta;
  samples: Float32Array;
  stems: StemMap | null;
  file: Blob | null;
  stemRate: number;
  /** Os stems salvos estavam estragados (motivo) e foram ignorados; o áudio está inteiro. */
  brokenStems: string | null;
}

/** Ganho que faz o stem caber em ±1 sem cortar o pico. */
export function fitGain(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]!));
  return peak > 1 ? 1 / peak : 1;
}

function scaled(samples: Float32Array, k: number): Float32Array {
  return k === 1 ? samples : samples.map((v) => v * k);
}

/** ID estável da música (mesmo nome + tamanho = mesma entrada na biblioteca). */
export function trackId(name: string, size: number): string {
  let h = 2166136261;
  const s = `${name}|${size}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `t${(h >>> 0).toString(16)}-${size.toString(36)}`;
}

/** Float32 [-1,1] → PCM 16 bits (metade do espaço, qualidade de CD). */
export function encodePcm16(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    out[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
  }
  return out.buffer;
}

/** PCM 16 bits → Float32 [-1,1]. */
export function decodePcm16(buffer: ArrayBuffer): Float32Array {
  const src = new Int16Array(buffer);
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i]! / 32768;
  return out;
}

export function librarySupported(): boolean {
  return typeof indexedDB !== 'undefined';
}

/** Pede ao navegador para não apagar a biblioteca quando faltar espaço (best-effort). */
export async function requestPersistentStorage(): Promise<void> {
  try {
    const st = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (st && typeof st.persist === 'function') await st.persist();
  } catch {
    /* opcional */
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB indisponível'));
    req.onblocked = () => reject(new Error('IndexedDB bloqueado por outra aba'));
  });
}

function reqValue<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('erro no IndexedDB'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('erro ao gravar na biblioteca'));
    tx.onabort = () => reject(tx.error ?? new Error('gravação cancelada'));
  });
}

export async function listLibrary(): Promise<LibraryMeta[]> {
  if (!librarySupported()) return [];
  const db = await openDb();
  try {
    const tx = db.transaction(META_STORE, 'readonly');
    const all = await reqValue(tx.objectStore(META_STORE).getAll() as IDBRequest<LibraryMeta[]>);
    return all.sort((a, b) => b.savedAt - a.savedAt);
  } finally {
    db.close();
  }
}

export async function getLibraryMeta(id: string): Promise<LibraryMeta | null> {
  if (!librarySupported()) return null;
  const db = await openDb();
  try {
    const tx = db.transaction(META_STORE, 'readonly');
    const meta = await reqValue(tx.objectStore(META_STORE).get(id) as IDBRequest<LibraryMeta | undefined>);
    return meta ?? null;
  } finally {
    db.close();
  }
}

/** Grava (ou atualiza) a música + stems na biblioteca. */
export async function saveTrackToLibrary(input: {
  id: string;
  name: string;
  duration: number;
  seed: number;
  samples: Float32Array;
  stems: StemMap | null;
  file: Blob | null;
  aiSkipped?: boolean;
}): Promise<LibraryMeta> {
  if (!librarySupported()) throw new Error('Biblioteca não suportada neste navegador');
  const sampleBuf = encodePcm16(input.samples);
  let stemsBlob: Partial<Record<StemKey, ArrayBuffer>> | null = null;
  const gains: Partial<Record<StemKey, number>> = {};
  let bytes = sampleBuf.byteLength;
  if (input.stems) {
    stemsBlob = {};
    for (const k of STEM_KEYS) {
      const s = input.stems[k];
      if (!s || s.length === 0) continue;
      const g = fitGain(s);
      gains[k] = g;
      const b = encodePcm16(scaled(s, g));
      stemsBlob[k] = b;
      bytes += b.byteLength;
    }
  }
  bytes += input.file?.size ?? 0;
  const hasStems = !!stemsBlob && Object.keys(stemsBlob).length > 0;
  const meta: LibraryMeta = {
    id: input.id,
    name: input.name,
    duration: input.duration,
    savedAt: Date.now(),
    seed: input.seed,
    hasStems,
    bytes,
    hasFile: !!input.file,
    aiSkipped: !hasStems && !!input.aiSkipped,
    ...(hasStems ? { stemsChecked: STEMS_CHECK_VERSION } : {}),
  };
  const blob: AudioBlob = { id: input.id, samples: sampleBuf, stems: hasStems ? stemsBlob : null, gains, ...(input.file ? { file: input.file } : {}) };
  const db = await openDb();
  try {
    const tx = db.transaction([META_STORE, AUDIO_STORE], 'readwrite');
    tx.objectStore(META_STORE).put(meta);
    tx.objectStore(AUDIO_STORE).put(blob);
    await txDone(tx);
    void requestPersistentStorage();
    return meta;
  } finally {
    db.close();
  }
}

/** Motivo pelo qual os stems salvos não prestam, ou null se estão bons. */
export function savedStemsProblem(samples: Float32Array, stems: StemMap): string | null {
  const mix = resampleMono(samples, ANALYSIS_SAMPLE_RATE, STEM_SAMPLE_RATE);
  const sized: StemMap = {};
  for (const k of STEM_KEYS) {
    const s = stems[k];
    if (!s) return `faltou o stem ${k}`;
    // a reamostragem arredonda a duração: iguala antes de comparar amostra por amostra
    if (Math.abs(s.length - mix.length) > STEM_SAMPLE_RATE * 0.1) return `o stem ${k} veio com duração errada`;
    const fit = new Float32Array(mix.length);
    fit.set(s.subarray(0, mix.length));
    sized[k] = fit;
  }
  return checkStems(mix, sized).reason;
}

/** Lê uma música da biblioteca (amostras + stems, se houver). */
export async function loadTrackFromLibrary(id: string): Promise<LoadedTrack | null> {
  if (!librarySupported()) return null;
  const db = await openDb();
  try {
    const tx = db.transaction([META_STORE, AUDIO_STORE], 'readonly');
    const metaP = reqValue(tx.objectStore(META_STORE).get(id) as IDBRequest<LibraryMeta | undefined>);
    const blobP = reqValue(tx.objectStore(AUDIO_STORE).get(id) as IDBRequest<AudioBlob | undefined>);
    const [meta, blob] = await Promise.all([metaP, blobP]);
    if (!meta || !blob) return null;
    const samples = decodePcm16(blob.samples);
    let stems: StemMap | null = null;
    if (blob.stems) {
      stems = {};
      for (const k of STEM_KEYS) {
        const b = blob.stems[k];
        if (b) stems[k] = scaled(decodePcm16(b), 1 / (blob.gains?.[k] ?? 1));
      }
    }
    // versões antigas gravavam o que a GPU devolvesse; confere uma vez e lembra o resultado
    let brokenStems: string | null = null;
    if (stems && meta.stemsChecked !== STEMS_CHECK_VERSION) {
      brokenStems = savedStemsProblem(samples, stems);
      if (brokenStems) stems = null;
      else {
        meta.stemsChecked = STEMS_CHECK_VERSION;
        const put = db.transaction(META_STORE, 'readwrite');
        put.objectStore(META_STORE).put(meta);
        await txDone(put).catch(() => undefined);
      }
    }
    return { meta, samples, stems, file: blob.file ?? null, stemRate: STEM_SAMPLE_RATE, brokenStems };
  } finally {
    db.close();
  }
}

export async function deleteTrackFromLibrary(id: string): Promise<void> {
  if (!librarySupported()) return;
  const db = await openDb();
  try {
    const tx = db.transaction([META_STORE, AUDIO_STORE], 'readwrite');
    tx.objectStore(META_STORE).delete(id);
    tx.objectStore(AUDIO_STORE).delete(id);
    await txDone(tx);
  } finally {
    db.close();
  }
}
