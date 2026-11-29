import { describe, expect, test } from 'bun:test';
import { WagerMetrics } from '../../src/modules/observability/metrics/wager-metrics';
import { metricValue, parseMetrics } from '../support/metrics';

// design/03 § Métricas: lista única. Se alguém renomear uma métrica ou label, este teste quebra.
const DESIGN_03: { name: string; type: 'counter' | 'gauge' | 'histogram'; labels: string[] }[] = [
  { name: 'wager_transactions_total', type: 'counter', labels: ['kind', 'status', 'source'] },
  { name: 'idempotent_replays_total', type: 'counter', labels: ['source'] },
  { name: 'idempotency_conflicts_total', type: 'counter', labels: ['source'] },
  { name: 'inbox_duplicates_total', type: 'counter', labels: [] },
  { name: 'sqs_retries_total', type: 'counter', labels: ['reason'] },
  { name: 'sqs_dlq_messages_total', type: 'counter', labels: ['reason'] },
  { name: 'wallet_lock_timeouts_total', type: 'counter', labels: [] },
  { name: 'wallet_lock_wait_seconds', type: 'histogram', labels: [] },
  { name: 'wallet_lock_hold_seconds', type: 'histogram', labels: [] },
  { name: 'wallet_not_found_total', type: 'counter', labels: ['source'] },
  { name: 'idempotency_unique_retry_total', type: 'counter', labels: ['constraint'] },
  { name: 'reversal_unique_violation_total', type: 'counter', labels: [] },
  { name: 'settlement_unique_violation_total', type: 'counter', labels: [] },
  { name: 'wager_processing_duration_seconds', type: 'histogram', labels: ['source', 'status'] },
  { name: 'outbox_lag_seconds', type: 'gauge', labels: [] },
  { name: 'outbox_pending_messages', type: 'gauge', labels: [] },
  { name: 'outbox_publish_failures_total', type: 'counter', labels: [] },
  { name: 'pending_reference_transactions', type: 'gauge', labels: [] },
  { name: 'reconciliation_mismatch_total', type: 'counter', labels: [] },
];

describe('WagerMetrics', () => {
  test('registra exatamente as 19 métricas de design/03, com tipo e labels', async () => {
    const metrics = new WagerMetrics();
    const json = await metrics.registry.getMetricsAsJSON();
    const registered = json.map((m) => m.name).sort();
    expect(registered).toEqual(DESIGN_03.map((m) => m.name).sort());
    for (const expected of DESIGN_03) {
      const metric = metrics.registry.getSingleMetric(expected.name) as unknown as { labelNames: string[] } | undefined;
      expect(String(json.find((m) => m.name === expected.name)?.type)).toBe(expected.type);
      expect([...(metric?.labelNames ?? [])].sort()).toEqual([...expected.labels].sort());
    }
  });

  test('cada método incrementa a série certa', async () => {
    const m = new WagerMetrics();
    m.transactionDecided('http', 'BET', 'PROCESSED');
    m.replay('http');
    m.replay('http');
    m.conflict('sqs');
    m.inboxDuplicate();
    m.sqsRetry('LOCK_TIMEOUT');
    m.sqsDeadLettered('VALIDATION_ERROR');
    m.lockTimeout();
    m.lockWait(0.003);
    m.lockHold(0.02);
    m.walletMissing('sqs');
    m.uniqueRetry('uq_tx_provider_key');
    m.reversalUniqueViolation();
    m.processed('http', 'PROCESSED', 0.04);
    m.outbox(12.5, 3);
    m.outboxPublishFailed(2);
    m.pendingReferenceCount(4);
    m.reconciliationMismatch();

    const s = parseMetrics(await m.render());
    expect(metricValue(s, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'http' })).toBe(1);
    expect(metricValue(s, 'idempotent_replays_total', { source: 'http' })).toBe(2);
    expect(metricValue(s, 'idempotency_conflicts_total', { source: 'sqs' })).toBe(1);
    expect(metricValue(s, 'inbox_duplicates_total')).toBe(1);
    expect(metricValue(s, 'sqs_retries_total', { reason: 'LOCK_TIMEOUT' })).toBe(1);
    expect(metricValue(s, 'sqs_dlq_messages_total', { reason: 'VALIDATION_ERROR' })).toBe(1);
    expect(metricValue(s, 'wallet_lock_timeouts_total')).toBe(1);
    expect(metricValue(s, 'wallet_lock_wait_seconds_count')).toBe(1);
    expect(metricValue(s, 'wallet_lock_wait_seconds_bucket', { le: '0.005' })).toBe(1);
    expect(metricValue(s, 'wallet_lock_hold_seconds_bucket', { le: '0.01' })).toBe(0);
    expect(metricValue(s, 'wallet_lock_hold_seconds_bucket', { le: '0.025' })).toBe(1);
    expect(metricValue(s, 'wallet_not_found_total', { source: 'sqs' })).toBe(1);
    expect(metricValue(s, 'idempotency_unique_retry_total', { constraint: 'uq_tx_provider_key' })).toBe(1);
    expect(metricValue(s, 'reversal_unique_violation_total')).toBe(1);
    expect(metricValue(s, 'wager_processing_duration_seconds_count', { source: 'http', status: 'PROCESSED' })).toBe(1);
    expect(metricValue(s, 'outbox_lag_seconds')).toBe(12.5);
    expect(metricValue(s, 'outbox_pending_messages')).toBe(3);
    expect(metricValue(s, 'outbox_publish_failures_total')).toBe(2);
    expect(metricValue(s, 'pending_reference_transactions')).toBe(4);
    expect(metricValue(s, 'reconciliation_mismatch_total')).toBe(1);
  });

  test('duas instâncias não dividem o registry (sem estado global)', async () => {
    const a = new WagerMetrics();
    const b = new WagerMetrics();
    a.inboxDuplicate();
    expect(metricValue(parseMetrics(await b.render()), 'inbox_duplicates_total')).toBe(0);
  });
});
