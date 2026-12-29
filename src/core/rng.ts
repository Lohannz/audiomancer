/** RNG determinístico (mulberry32). Mesma seed = mesma sequência. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randRange(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function pickWeighted<T>(rng: () => number, items: T[], weights: number[]): T | null {
  let total = 0;
  for (const w of weights) total += Math.max(0, w);
  if (total <= 0 || items.length === 0) return null;
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= Math.max(0, weights[i] ?? 0);
    if (r <= 0) return items[i] ?? null;
  }
  return items[items.length - 1] ?? null;
}
