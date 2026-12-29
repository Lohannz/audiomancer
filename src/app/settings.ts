/** Opções do jogador, guardadas no navegador. */
export interface Settings {
  /** Volume da música e dos efeitos sonoros (0..1). */
  music: number;
  sfx: number;
  /** Menos clarões e nenhum tremor de tela. */
  reduceFx: boolean;
}

const KEY = 'audiomancer-settings';

function prefersReduced(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function unit(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;
}

/** Lê o JSON salvo sem confiar nele: campo ausente ou estragado volta ao padrão. */
export function parseSettings(raw: string | null, reduced = false): Settings {
  let o: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const v: unknown = JSON.parse(raw ?? '{}');
    if (v && typeof v === 'object') o = v;
  } catch {
    /* JSON quebrado: usa os padrões */
  }
  return {
    music: unit(o.music, 0.8),
    sfx: unit(o.sfx, 0.7),
    reduceFx: typeof o.reduceFx === 'boolean' ? o.reduceFx : reduced,
  };
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // armazenamento bloqueado
  }
}

/** Objeto único e mutável: renderizadores leem direto dele a cada quadro. */
export const settings: Settings = parseSettings(read(), prefersReduced());

export function updateSettings(patch: Partial<Settings>): void {
  Object.assign(settings, patch);
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* vale só nesta sessão */
  }
}
