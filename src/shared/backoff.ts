/**
 * Backoff exponencial: base · 2^(attempt−1), limitado a max. `attempt` começa em 1.
 * Ex.: base 1s → 1s, 2s, 4s, 8s … até max.
 */
export function exponentialBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError(`attempt must be an integer >= 1, got ${attempt}`);
  }
  // 2^30 já excede qualquer max razoável; evita overflow em attempts grandes
  const factor = 2 ** Math.min(attempt - 1, 30);
  return Math.min(baseMs * factor, maxMs);
}

export function addMs(date: Date, ms: number): Date {
  return new Date(date.getTime() + ms);
}
