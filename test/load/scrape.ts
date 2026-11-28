// Leitura do /metrics das instâncias durante a carga (plano do G7, D7/D8).
import { type MetricSnapshot, readMetrics } from '../support/metrics';
import { histogramQuantile } from './stats';

export async function snapshotAll(baseUrls: readonly string[]): Promise<MetricSnapshot[]> {
  return Promise.all(baseUrls.map((url) => readMetrics(url)));
}

/** Soma, entre instâncias, do delta de todas as séries de `name` (counter ou `_count`/`_sum`). */
export function summedDelta(before: readonly MetricSnapshot[], after: readonly MetricSnapshot[], name: string): number {
  let total = 0;
  after.forEach((snap, i) => {
    const prev = before[i];
    for (const [key, value] of snap) {
      if (key !== name && !key.startsWith(`${name}{`)) continue;
      total += value - (prev?.get(key) ?? 0);
    }
  });
  return total;
}

/** Deltas por série (chave completa com labels), somados entre instâncias; só séries com delta ≠ 0. */
export function seriesDeltas(before: readonly MetricSnapshot[], after: readonly MetricSnapshot[], name: string): Record<string, number> {
  const out: Record<string, number> = {};
  after.forEach((snap, i) => {
    const prev = before[i];
    for (const [key, value] of snap) {
      if (key !== name && !key.startsWith(`${name}{`)) continue;
      const delta = value - (prev?.get(key) ?? 0);
      if (delta !== 0) out[key] = (out[key] ?? 0) + delta;
    }
  });
  return out;
}

const LE = /le="([^"]+)"/;

/**
 * Quantil aproximado do histograma `name` (sem labels além de `le`, ou filtrando por `match` na chave),
 * pelo delta dos baldes somado entre instâncias.
 */
export function histogramDeltaQuantile(
  before: readonly MetricSnapshot[],
  after: readonly MetricSnapshot[],
  name: string,
  q: number,
  match: (key: string) => boolean = () => true,
): number | undefined {
  const buckets = new Map<number, number>();
  after.forEach((snap, i) => {
    const prev = before[i];
    for (const [key, value] of snap) {
      if (!key.startsWith(`${name}_bucket{`) || !match(key)) continue;
      const le = LE.exec(key)?.[1];
      if (le === undefined) continue;
      const bound = le === '+Inf' ? Number.POSITIVE_INFINITY : Number.parseFloat(le);
      buckets.set(bound, (buckets.get(bound) ?? 0) + value - (prev?.get(key) ?? 0));
    }
  });
  return histogramQuantile(buckets, q);
}

/** Amostrador de 1 s das gauges da outbox: guarda o máximo entre instâncias e no tempo (D8). */
export function startGaugeSampler(baseUrls: readonly string[]): { stop: () => Promise<{ maxLagSeconds: number; maxPending: number }> } {
  let maxLagSeconds = 0;
  let maxPending = 0;
  let running = true;
  const loop = (async () => {
    while (running) {
      try {
        for (const snap of await snapshotAll(baseUrls)) {
          maxLagSeconds = Math.max(maxLagSeconds, snap.get('outbox_lag_seconds') ?? 0);
          maxPending = Math.max(maxPending, snap.get('outbox_pending_messages') ?? 0);
        }
      } catch {
        // instância ocupada: a próxima amostra cobre
      }
      await Bun.sleep(1_000);
    }
  })();
  return {
    stop: async () => {
      running = false;
      await loop;
      return { maxLagSeconds, maxPending };
    },
  };
}
