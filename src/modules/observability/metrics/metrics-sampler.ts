import type { MikroORM } from '@mikro-orm/postgresql';
import { describeError, logEvent } from '../../../infrastructure/log';
import { type BackgroundWorker, PollingLoop } from '../../../infrastructure/workers/worker';
import type { WagerMetrics } from './wager-metrics';

/** Intervalo próprio das gauges (design/03; ADR-005), fora do laço de publicação. */
export const SAMPLE_INTERVAL_MS = 5_000;

export interface MetricsSamplerOptions {
  /** Instância com OUTBOX_ENABLED: amostra `outbox_lag_seconds` e `outbox_pending_messages` (plano do G6, D10). */
  outbox: boolean;
  /** Instância com PENDING_WORKER_ENABLED: amostra `pending_reference_transactions`. */
  pendingReferences: boolean;
}

interface OutboxRow {
  pending: string | number;
  lag_seconds: string | number | null;
}

/**
 * Gauges globais (iguais em todas as instâncias; no Prometheus usa-se `max()`). Leitura simples, sem
 * transação; falha de leitura → `warn` e o último valor continua exposto.
 */
export class MetricsSampler implements BackgroundWorker {
  readonly name = 'metrics-sampler';
  private readonly loop: PollingLoop;

  constructor(
    private readonly orm: MikroORM,
    private readonly metrics: WagerMetrics,
    private readonly options: MetricsSamplerOptions,
    intervalMs = SAMPLE_INTERVAL_MS,
  ) {
    this.loop = new PollingLoop(
      async () => {
        await this.sampleOnce();
        return false;
      },
      intervalMs,
      intervalMs,
      (error) => logEvent('warn', 'metrics.sample_failed', { error: describeError(error) }),
      this.name,
    );
  }

  async sampleOnce(): Promise<void> {
    const em = this.orm.em.fork();
    if (this.options.outbox) {
      const [row] = (await em.execute(
        `SELECT count(*) AS pending,
                COALESCE(extract(epoch FROM now() - min(occurred_at)), 0) AS lag_seconds
           FROM outbox_messages
          WHERE published_at IS NULL`,
      )) as OutboxRow[];
      this.metrics.outbox(Math.max(0, Number(row?.lag_seconds ?? 0)), Number(row?.pending ?? 0));
    }
    if (this.options.pendingReferences) {
      const [row] = (await em.execute(
        `SELECT count(*) AS pending FROM wager_transactions WHERE status = 'PENDING_REFERENCE'`,
      )) as { pending: string | number }[];
      this.metrics.pendingReferenceCount(Number(row?.pending ?? 0));
    }
  }

  async start(): Promise<void> {
    this.loop.start();
  }

  async stop(): Promise<void> {
    await this.loop.stop();
  }
}
