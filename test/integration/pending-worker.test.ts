import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { balanceOf, txByExternal } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, testSqsClient } from '../support/sqs';

// G4.5 (ADR-009): o PendingReferenceWorker resolve REFUND/ROLLBACK que chegaram antes da referência.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;
let ttlApp: RunningApp;
const fast = { PENDING_BASE_DELAY_MS: '50', PENDING_MAX_DELAY_MS: '200', PENDING_WORKER_INTERVAL_MS: '100' };

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'pending');
  app = await startApp({ ...queues.env, ...fast, CONSUMER_ENABLED: 'false', OUTBOX_ENABLED: 'false', PENDING_MAX_ATTEMPTS: '1000' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await ttlApp?.stop();
  await deleteRunQueues(sqs, queues);
});

const brl = (amount: string) => ({ amount, currency: 'BRL' });
const eventsOf = async (aggregateId: string) =>
  ((await testDb()`select event_type from outbox_messages where aggregate_id = ${aggregateId} order by occurred_at`) as { event_type: string }[]).map(
    (r) => r.event_type,
  );

describe('PendingReferenceWorker', () => {
  test('REFUND antes da BET → 202 → BET → o worker aplica; saldo final = inicial; reenvio devolve PROCESSED com replay', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const betExt = `bet-${newId()}`;
    const refund = wagerBody(w, { kind: 'REFUND', money: brl('25.00'), referenceExternalTransactionId: betExt });
    const refundKey = `key-${newId()}`;
    const first = await submitWager(app.baseUrl, refund, refundKey);
    expect(first.status).toBe(202);
    expect(first.body['status']).toBe('PENDING_REFERENCE');

    const bet = await submitWager(app.baseUrl, wagerBody(w, { externalTransactionId: betExt, money: brl('25.00') }));
    expect(bet.status).toBe(201);
    await pollUntil(
      async () => ((await txByExternal('provider-a', refund['externalTransactionId'] as string))?.status === 'PROCESSED' ? true : undefined),
      { what: 'REFUND aplicado pelo worker' },
    );
    expect(await balanceOf(w.walletId)).toBe('100.00');
    const refundId = first.body['transactionId'] as string;
    expect(await eventsOf(refundId)).toEqual(['WagerTransactionPendingReference', 'WagerTransactionProcessed']);

    const again = await submitWager(app.baseUrl, refund, refundKey);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ transactionId: refundId, status: 'PROCESSED', idempotentReplay: true, balance: brl('100.00') });
    await assertLedgerConsistent(w.walletId);
  }, 20_000);

  test('sem a referência, o worker reagenda: attempts sobe e nenhum evento novo é gravado', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const refund = wagerBody(w, { kind: 'ROLLBACK', money: brl('10.00'), referenceExternalTransactionId: `nunca-${newId()}` });
    const res = await submitWager(app.baseUrl, refund);
    expect(res.status).toBe(202);
    const row = await pollUntil(
      async () => {
        const r = await txByExternal('provider-a', refund['externalTransactionId'] as string);
        return r && r.attempts >= 3 ? r : undefined;
      },
      { what: 'três reagendamentos' },
    );
    expect(row.status).toBe('PENDING_REFERENCE');
    expect(await eventsOf(res.body['transactionId'] as string)).toEqual(['WagerTransactionPendingReference']);
    expect(await balanceOf(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  }, 20_000);

  test('TTL curto → REJECTED / REFERENCE_NOT_FOUND + WagerTransactionRejected (INV-S05)', async () => {
    ttlApp = await startApp({ ...queues.env, ...fast, CONSUMER_ENABLED: 'false', OUTBOX_ENABLED: 'false', PENDING_TTL_MS: '400' });
    const w = await createWalletHttp(ttlApp.baseUrl, '100.00');
    const refund = wagerBody(w, { kind: 'REFUND', money: brl('5.00'), referenceExternalTransactionId: `nunca-${newId()}` });
    const res = await submitWager(ttlApp.baseUrl, refund);
    expect(res.status).toBe(202);
    const row = await pollUntil(
      async () => {
        const r = await txByExternal('provider-a', refund['externalTransactionId'] as string);
        return r?.status === 'REJECTED' ? r : undefined;
      },
      { what: 'REFUND esgotado' },
    );
    expect(row.failure_code).toBe('REFERENCE_NOT_FOUND');
    expect(row.next_attempt_at).toBeNull();
    expect(await eventsOf(res.body['transactionId'] as string)).toEqual(['WagerTransactionPendingReference', 'WagerTransactionRejected']);
    // reenviar com outra key não reabre a pendência: mesmo externalId com key diferente é conflito (ADR-004)
    expect((await submitWager(ttlApp.baseUrl, refund)).status).toBe(409);
    await assertLedgerConsistent(w.walletId);
  }, 20_000);
});
