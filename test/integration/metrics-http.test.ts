import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock, newId } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { metricDelta, metricValue, readMetrics } from '../support/metrics';

// G6.2 (design/03; README §12): métricas do fluxo HTTP em GET /metrics, medidas por delta numa app própria.
let app: RunningApp;
beforeAll(async () => {
  app = await startApp({ CONSUMER_ENABLED: 'false', OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

const BET_PROCESSED = { kind: 'BET', status: 'PROCESSED', source: 'http' };

describe('GET /metrics', () => {
  test('aberto, sem token, em texto do Prometheus', async () => {
    const res = await fetch(`${app.baseUrl}/metrics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('# TYPE wager_transactions_total counter');
    expect(text).toContain('# TYPE wallet_lock_wait_seconds histogram');
  });

  test('BET nova, replay e conflito: cada um só no seu counter (D5)', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const body = wagerBody(w);
    const key = `key-${newId()}`;
    const before = await readMetrics(app.baseUrl);

    expect((await submitWager(app.baseUrl, body, key)).status).toBe(201);
    expect((await submitWager(app.baseUrl, body, key)).status).toBe(200);
    expect((await submitWager(app.baseUrl, { ...body, money: { amount: '26.00', currency: 'BRL' } }, key)).status).toBe(409);

    const after = await readMetrics(app.baseUrl);
    expect(metricDelta(before, after, 'wager_transactions_total', BET_PROCESSED)).toBe(1);
    expect(metricDelta(before, after, 'idempotent_replays_total', { source: 'http' })).toBe(1);
    expect(metricDelta(before, after, 'idempotency_conflicts_total', { source: 'http' })).toBe(1);
    expect(metricDelta(before, after, 'wager_processing_duration_seconds_count', { source: 'http', status: 'PROCESSED' })).toBe(2);
    expect(metricDelta(before, after, 'wager_processing_duration_seconds_count', { source: 'http', status: 'IDEMPOTENCY_CONFLICT' })).toBe(1);
    // toda transação financeira com lock obtido mede espera e tempo segurado
    expect(metricDelta(before, after, 'wallet_lock_wait_seconds_count')).toBe(3);
    expect(metricDelta(before, after, 'wallet_lock_hold_seconds_count')).toBe(3);
    await assertLedgerConsistent(w.walletId);
  });

  test('rejeição de negócio conta com status REJECTED', async () => {
    const w = await createWalletHttp(app.baseUrl, '10.00');
    const before = await readMetrics(app.baseUrl);
    expect((await submitWager(app.baseUrl, wagerBody(w))).status).toBe(422);
    const after = await readMetrics(app.baseUrl);
    expect(metricDelta(before, after, 'wager_transactions_total', { kind: 'BET', status: 'REJECTED', source: 'http' })).toBe(1);
    await assertLedgerConsistent(w.walletId);
  });

  test('wallet inexistente → wallet_not_found_total{source="http"}', async () => {
    const before = await readMetrics(app.baseUrl);
    const res = await submitWager(app.baseUrl, wagerBody({ walletId: newId(), playerId: newId() }));
    expect(res.status).toBe(422);
    const after = await readMetrics(app.baseUrl);
    expect(metricDelta(before, after, 'wallet_not_found_total', { source: 'http' })).toBe(1);
    expect(metricDelta(before, after, 'wallet_lock_hold_seconds_count')).toBe(0);
  });

  test('lock segurado por outra conexão → 503 e wallet_lock_timeouts_total', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const before = await readMetrics(app.baseUrl);
    const lock = await holdWalletLock(w.walletId);
    let status: number;
    try {
      status = (await submitWager(app.baseUrl, wagerBody(w))).status;
    } finally {
      await lock.release();
    }
    expect(status).toBe(503);
    const after = await readMetrics(app.baseUrl);
    expect(metricDelta(before, after, 'wallet_lock_timeouts_total')).toBe(1);
    expect(metricDelta(before, after, 'wager_processing_duration_seconds_count', { source: 'http', status: 'LOCK_TIMEOUT' })).toBe(1);
    expect(metricValue(after, 'wallet_lock_wait_seconds_bucket', { le: '+Inf' })).toBeGreaterThan(0);
    await assertLedgerConsistent(w.walletId);
  });
});
