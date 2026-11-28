// Estatística do teste de carga (plano do G7, D6/D7). Funções puras: testadas em test/unit/load-stats.test.ts.
// Aqui só há tempos e contagens; nenhum valor monetário passa por `number`.

export interface Sample {
  /** ms desde o início da rodada */
  at: number;
  latencyMs: number;
  /** status HTTP; 0 = falha de rede */
  status: number;
  /** `failureCode` (422), `error.code` (4xx/5xx) ou `NETWORK` */
  code: string | undefined;
  kind: string;
}

export interface LatencySummary {
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/** Percentil por nearest-rank sobre amostras **ordenadas**: menor valor com pelo menos p% das amostras ≤ ele. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (p <= 0) return sorted[0] as number;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(rank, sorted.length) - 1] as number;
}

export function summarizeLatency(latencies: readonly number[]): LatencySummary {
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length === 0 ? 0 : (sorted[sorted.length - 1] as number),
  };
}

/** Resposta esperada × erro (D6): 5xx, rede e status inesperado são erro; 422 e 202 são resultado de negócio. */
export type Outcome = 'applied' | 'replay' | 'rejected' | 'pending' | 'conflict' | 'error';

export function outcomeOf(status: number): Outcome {
  if (status === 201) return 'applied';
  if (status === 200) return 'replay';
  if (status === 422) return 'rejected';
  if (status === 202) return 'pending';
  if (status === 409) return 'conflict';
  return 'error';
}

export interface RunSummary {
  measuredSeconds: number;
  total: number;
  throughput: number;
  latency: LatencySummary;
  byOutcome: Record<Outcome, number>;
  /** `<status> <code>` → contagem */
  byStatusCode: Record<string, number>;
  byKind: Record<string, number>;
  errorRate: number;
}

/** Resume só as amostras depois do aquecimento (`warmupMs`). */
export function summarizeRun(samples: readonly Sample[], warmupMs: number, endMs: number): RunSummary {
  const measured = samples.filter((s) => s.at >= warmupMs);
  const measuredSeconds = Math.max(0.001, (endMs - warmupMs) / 1000);
  const byOutcome: Record<Outcome, number> = { applied: 0, replay: 0, rejected: 0, pending: 0, conflict: 0, error: 0 };
  const byStatusCode: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const s of measured) {
    byOutcome[outcomeOf(s.status)] += 1;
    const key = s.code === undefined ? String(s.status) : `${s.status} ${s.code}`;
    byStatusCode[key] = (byStatusCode[key] ?? 0) + 1;
    byKind[s.kind] = (byKind[s.kind] ?? 0) + 1;
  }
  return {
    measuredSeconds,
    total: measured.length,
    throughput: measured.length / measuredSeconds,
    latency: summarizeLatency(measured.map((s) => s.latencyMs)),
    byOutcome,
    byStatusCode,
    byKind,
    errorRate: measured.length === 0 ? 0 : byOutcome.error / measured.length,
  };
}

/**
 * Quantil aproximado de um histograma Prometheus a partir dos **deltas** dos baldes cumulativos (`le` → contagem).
 * Devolve o limite superior do primeiro balde que alcança o quantil (`Infinity` se cair no `+Inf`), ou `undefined`
 * sem observações. Não interpola: o relatório diz "p99 ≤ X s" (D7).
 */
export function histogramQuantile(buckets: ReadonlyMap<number, number>, q: number): number | undefined {
  const ordered = [...buckets.entries()].sort(([a], [b]) => a - b);
  const total = ordered.length === 0 ? 0 : (ordered[ordered.length - 1] as [number, number])[1];
  if (total <= 0) return undefined;
  const target = q * total;
  for (const [le, cumulative] of ordered) if (cumulative >= target) return le;
  return Number.POSITIVE_INFINITY;
}
