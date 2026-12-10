import { normalizeName } from "./courseFamily";

/** 32-bit FNV-1a hash of the normalized course name. */
export function nameSeed(name: string): number {
  let h = 0x811c9dc5;
  for (const ch of normalizeName(name)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Sum of the name's character codes; picks grid positions for the motif marks. */
export function nameSum(name: string): number {
  let sum = 0;
  for (const ch of normalizeName(name)) sum += ch.charCodeAt(0);
  return sum;
}

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
