import { Counter, Gauge, Histogram, Registry } from 'prom-client';

/** Label `source` de design/03. */
export type MetricSource = 'http' | 'sqs' | 'worker';

/** Baldes (plano do G6, D12): o lock_timeout é 2 s, o statement_timeout 5 s. */
export const LOCK_BUCKETS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5];
export const PROCESSING_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/**
 * Lista única de métricas (design/03), num `Registry` próprio (não o global do prom-client). Única peça que
 * importa `prom-client`: o resto da app chama estes métodos tipados. Labels só de conjunto pequeno: nada de
 * walletId/transactionId.
 */
export class WagerMetrics {
  readonly registry = new Registry();

  private readonly transactions = this.counter('wager_transactions_total', 'Transações decididas (sem replays), por kind, status e origem', ['kind', 'status', 'source']);
  private readonly replays = this.counter('idempotent_replays_total', 'Respostas de replay idempotente (mesma key/payload ou mesmo messageId)', ['source']);
  private readonly conflicts = this.counter('idempotency_conflicts_total', 'Conflitos de idempotência (mesma key com payload diferente etc.)', ['source']);
  private readonly inboxDuplicates = this.counter('inbox_duplicates_total', 'Mensagens repetidas detectadas pela inbox (mesmo messageId)', []);
  private readonly sqsRetries = this.counter('sqs_retries_total', 'Mensagens devolvidas à fila para nova tentativa', ['reason']);
  private readonly sqsDlq = this.counter('sqs_dlq_messages_total', 'Mensagens enviadas explicitamente à DLQ', ['reason']);
  private readonly lockTimeouts = this.counter('wallet_lock_timeouts_total', 'lock_timeout (55P03) no lock da wallet', []);
  private readonly lockWaitHistogram = this.histogram('wallet_lock_wait_seconds', 'Duração do SELECT … FOR UPDATE da wallet', [], LOCK_BUCKETS);
  private readonly lockHoldHistogram = this.histogram('wallet_lock_hold_seconds', 'Do lock da wallet até o fim da transação', [], LOCK_BUCKETS);
  private readonly walletNotFound = this.counter('wallet_not_found_total', 'Operações para wallet inexistente', ['source']);
  private readonly uniqueRetries = this.counter('idempotency_unique_retry_total', '23505 tratado com reexecução (ADR-004)', ['constraint']);
  private readonly reversalViolations = this.counter('reversal_unique_violation_total', '23505 em uq_tx_single_reversal (ADR-007)', []);
  private readonly settlementViolations = this.counter('settlement_unique_violation_total', '23505 em uq_tx_single_settlement (ADR-014)', []);
  private readonly processing = this.histogram(
    'wager_processing_duration_seconds',
    'Duração do processamento de uma operação, por origem e status/código',
    ['source', 'status'],
    PROCESSING_BUCKETS,
  );
  private readonly outboxLag = this.gauge('outbox_lag_seconds', 'Idade do evento pendente mais antigo da outbox', []);
  private readonly outboxPending = this.gauge('outbox_pending_messages', 'Eventos ainda não publicados na outbox', []);
  private readonly outboxFailures = this.counter('outbox_publish_failures_total', 'Entradas da outbox que falharam ao publicar', []);
  private readonly pendingReferences = this.gauge('pending_reference_transactions', 'Transações em PENDING_REFERENCE', []);
  private readonly reconciliationMismatches = this.counter('reconciliation_mismatch_total', 'Reconciliações com divergência', []);

  transactionDecided(source: MetricSource, kind: string, status: string): void {
    this.transactions.inc({ source, kind, status });
  }
  replay(source: MetricSource): void {
    this.replays.inc({ source });
  }
  conflict(source: MetricSource): void {
    this.conflicts.inc({ source });
  }
  inboxDuplicate(): void {
    this.inboxDuplicates.inc();
  }
  sqsRetry(reason: string): void {
    this.sqsRetries.inc({ reason });
  }
  sqsDeadLettered(reason: string): void {
    this.sqsDlq.inc({ reason });
  }
  lockTimeout(): void {
    this.lockTimeouts.inc();
  }
  lockWait(seconds: number): void {
    this.lockWaitHistogram.observe(seconds);
  }
  lockHold(seconds: number): void {
    this.lockHoldHistogram.observe(seconds);
  }
  walletMissing(source: MetricSource): void {
    this.walletNotFound.inc({ source });
  }
  uniqueRetry(constraint: string): void {
    this.uniqueRetries.inc({ constraint });
  }
  reversalUniqueViolation(): void {
    this.reversalViolations.inc();
  }
  settlementUniqueViolation(): void {
    this.settlementViolations.inc();
  }
  processed(source: MetricSource, status: string, seconds: number): void {
    this.processing.observe({ source, status }, seconds);
  }
  outbox(lagSeconds: number, pending: number): void {
    this.outboxLag.set(lagSeconds);
    this.outboxPending.set(pending);
  }
  outboxPublishFailed(count = 1): void {
    this.outboxFailures.inc(count);
  }
  pendingReferenceCount(count: number): void {
    this.pendingReferences.set(count);
  }
  reconciliationMismatch(): void {
    this.reconciliationMismatches.inc();
  }

  render(): Promise<string> {
    return this.registry.metrics();
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  private counter<L extends string>(name: string, help: string, labelNames: L[]): Counter<L> {
    return new Counter({ name, help, labelNames, registers: [this.registry] });
  }
  private gauge<L extends string>(name: string, help: string, labelNames: L[]): Gauge<L> {
    return new Gauge({ name, help, labelNames, registers: [this.registry] });
  }
  private histogram<L extends string>(name: string, help: string, labelNames: L[], buckets: number[]): Histogram<L> {
    return new Histogram({ name, help, labelNames, buckets, registers: [this.registry] });
  }
}
