import { describe, expect, test } from 'bun:test';
import { metricDelta, metricKey, metricSum, metricValue, parseMetrics } from '../support/metrics';

// helper de teste do G6 (plano, passo 0): parser mínimo do formato texto do Prometheus
const sample = `# HELP idempotent_replays_total replays
# TYPE idempotent_replays_total counter
idempotent_replays_total{source="http"} 49
idempotent_replays_total{source="sqs"} 2
inbox_duplicates_total 3
wager_transactions_total{status="PROCESSED",kind="BET",source="http"} 1
wallet_lock_wait_seconds_bucket{le="0.005"} 7
wallet_lock_wait_seconds_bucket{le="+Inf"} 9
wallet_lock_wait_seconds_sum 0.42
wallet_lock_wait_seconds_count 9
`;

describe('parseMetrics', () => {
  const m = parseMetrics(sample);

  test('série com labels, em qualquer ordem', () => {
    expect(metricValue(m, 'idempotent_replays_total', { source: 'http' })).toBe(49);
    expect(metricValue(m, 'wager_transactions_total', { source: 'http', kind: 'BET', status: 'PROCESSED' })).toBe(1);
  });

  test('série sem labels', () => {
    expect(metricValue(m, 'inbox_duplicates_total')).toBe(3);
  });

  test('histograma: bucket, sum e count', () => {
    expect(metricValue(m, 'wallet_lock_wait_seconds_bucket', { le: '+Inf' })).toBe(9);
    expect(metricValue(m, 'wallet_lock_wait_seconds_sum')).toBe(0.42);
    expect(metricValue(m, 'wallet_lock_wait_seconds_count')).toBe(9);
  });

  test('série ausente vale 0', () => {
    expect(metricValue(m, 'reconciliation_mismatch_total')).toBe(0);
    expect(metricValue(m, 'idempotent_replays_total', { source: 'worker' })).toBe(0);
  });

  test('soma por nome e delta', () => {
    expect(metricSum(m, 'idempotent_replays_total')).toBe(51);
    const after = parseMetrics(sample.replace('{source="http"} 49', '{source="http"} 60'));
    expect(metricDelta(m, after, 'idempotent_replays_total', { source: 'http' })).toBe(11);
  });

  test('chave canônica com labels ordenados', () => {
    expect(metricKey('x', { b: '2', a: '1' })).toBe('x{a="1",b="2"}');
    expect(metricKey('x')).toBe('x');
  });
});
