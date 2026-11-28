import { describeError, logEvent } from '../../../infrastructure/log';
import { type BackgroundWorker, PollingLoop } from '../../../infrastructure/workers/worker';
import type { PendingResolution, ResolvePendingReferenceUseCase } from '../application/resolve-pending-reference.use-case';

/** PendingReferenceWorker (ADR-009): todas as instâncias, a cada 1 s (menos em teste), lote 20, lease 30 s. */
export class PendingReferenceWorker implements BackgroundWorker {
  readonly name = 'pending-reference-worker';
  private readonly loop: PollingLoop;

  constructor(useCase: ResolvePendingReferenceUseCase, intervalMs: number) {
    this.loop = new PollingLoop(
      async () => (await useCase.runOnce()) > 0,
      intervalMs,
      intervalMs,
      (error) => logEvent('error', 'pending_worker.cycle_failed', { error: describeError(error) }),
      'pending-reference-worker',
    );
  }

  static log(r: PendingResolution): void {
    if (r.type === 'ERROR') logEvent('warn', 'pending_worker.error', { transactionId: r.transactionId, error: describeError(r.error) });
    else if (r.type === 'FAILED') logEvent('error', 'pending_worker.failed', { transactionId: r.transactionId });
    else logEvent('info', `pending_worker.${r.type.toLowerCase()}`, { ...r });
  }

  async start(): Promise<void> {
    this.loop.start();
  }

  async stop(): Promise<void> {
    await this.loop.stop();
  }
}
