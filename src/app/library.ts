import { STEM_SAMPLE_RATE, type StemKey, type StemMap } from '../core/stemAnalysis';

/**
 * Biblioteca local de músicas (IndexedDB): guarda a faixa (mono 32 kHz) e os
 * stems separados por IA (mono 44,1 kHz) em PCM 16 bits, para tocar de novo sem
 * decodificar nem rodar o Demucs outra vez. Tudo fica no navegador do usuário.
 *
 * COMPATIBILIDADE: só o áudio é guardado, nunca o resultado da análise, então toda música
 * salva é relida com a análise atual ao abrir. Os campos novos são opcionais e o banco continua
 * na versão 1: o que já estava salvo abre igual, e uma versão antiga do jogo ainda lê tudo.
 *
 * NÃO DESTRUTIVO: salvar a faixa sem stems (`stems: null`) preserva os stems e ganhos já
 * guardados para o mesmo id — nunca apaga uma separação boa porque um redo/importação não
 * trouxe stems.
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
}

interface AudioBlob {
  id: string;
  /** Mono 32 kHz em PCM 16 bits. */
  samples: ArrayBuffer;
  /** Stems mono 44,1 kHz em PCM 16 bits, por instrumento. */
  stems: Partial<Record<StemKey, ArrayBuffer>> | null;
  /** Ganho aplicado antes de gravar (stem isolado pode passar de 1 e seria cortado); ausente = 1. */
  gains?: Partial<Record<StemKey, number>>;
}

export interface LoadedTrack {
  meta: LibraryMeta;
  samples: Float32Array;
  stems: StemMap | null;
  stemRate: number;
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

/** Float32 [-1,1] -> PCM 16 bits (metade do espaço, qualidade de CD). */
export function encodePcm16(samples: Float32Array): ArrayBuffer {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    out[i] = v >= 1 ? 32767 : v <= -1 ? -32768 : Math.round(v * 32767);
  }
  return out.buffer;
}

/** PCM 16 bits -> Float32 [-1,1]. */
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

/** Lê o blob de áudio existente (readonly), se houver. */
async function readExistingBlob(db: IDBDatabase, id: string): Promise<AudioBlob | null> {
  try {
    const tx = db.transaction(AUDIO_STORE, 'readonly');
    const blob = await reqValue(tx.objectStore(AUDIO_STORE).get(id) as IDBRequest<AudioBlob | undefined>);
    return blob ?? null;
  } catch {
    return null;
  }
}

export interface StoredStems {
  stems?: Partial<Record<StemKey, ArrayBuffer>> | null;
  gains?: Partial<Record<StemKey, number>>;
}

export interface EncodedStems {
  stemsBlob: Partial<Record<StemKey, ArrayBuffer>> | null;
  gains: Partial<Record<StemKey, number>>;
  bytes: number;
}

function encodeStems(stems: StemMap): EncodedStems {
  const gains: Partial<Record<StemKey, number>> = {};
  const stemsBlob: Partial<Record<StemKey, ArrayBuffer>> = {};
  let bytes = 0;
  for (const k of STEM_KEYS) {
    const s = stems[k];
    if (!s || s.length === 0) continue;
    const g = fitGain(s);
    gains[k] = g;
    const b = encodePcm16(scaled(s, g));
    stemsBlob[k] = b;
    bytes += b.byteLength;
  }
  return { stemsBlob: Object.keys(stemsBlob).length > 0 ? stemsBlob : null, gains, bytes };
}

/**
 * Decide o que gravar em relação aos stems: se vieram stems novos, codifica e
 * substitui; se vier null, preserva os stems/ganhos já salvos (não destrutivo).
 */
export function stemsForSave(stems: StemMap | null, existing: StoredStems | null): EncodedStems {
  if (stems) return encodeStems(stems);
  const prev = existing?.stems;
  if (prev && Object.keys(prev).length > 0) {
    let bytes = 0;
    for (const k of STEM_KEYS) {
      const b = prev[k];
      if (b) bytes += b.byteLength;
    }
    return { stemsBlob: prev, gains: existing?.gains ?? {}, bytes };
  }
  return { stemsBlob: null, gains: {}, bytes: 0 };
}

/**
 * Grava (ou atualiza) a música + stems na biblioteca. Se `stems` for null, os
 * stems/ganhos já guardados para o mesmo id são preservados (não destrutivo).
 */
export async function saveTrackToLibrary(input: {
  id: string;
  name: string;
  duration: number;
  seed: number;
  samples: Float32Array;
  stems: StemMap | null;
}): Promise<LibraryMeta> {
  if (!librarySupported()) throw new Error('Biblioteca não suportada neste navegador');
  const sampleBuf = encodePcm16(input.samples);
  const db = await openDb();
  try {
    // preserva uma separação já salva: salvar a faixa sem stems não pode apagá-los
    const existing = input.stems ? null : await readExistingBlob(db, input.id);
    const enc = stemsForSave(input.stems, existing);
    const stemsBlob = enc.stemsBlob;
    const gains = enc.gains;
    const hasStems = !!stemsBlob && Object.keys(stemsBlob).length > 0;
    const bytes = sampleBuf.byteLength + enc.bytes;
    const meta: LibraryMeta = {
      id: input.id,
      name: input.name,
      duration: input.duration,
      savedAt: Date.now(),
      seed: input.seed,
      hasStems,
      bytes,
    };
    const blob: AudioBlob = {
      id: input.id,
      samples: sampleBuf,
      stems: hasStems ? stemsBlob : null,
      gains,
    };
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
      if (Object.keys(stems).length === 0) stems = null;
    }
    return { meta, samples, stems, stemRate: STEM_SAMPLE_RATE };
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
