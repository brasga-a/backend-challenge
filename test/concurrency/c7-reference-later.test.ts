import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId } from '../support/db';
import { createWalletHttp } from '../support/http';
import { balanceOf, newMessage, txByExternal } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, sendWagerMessage, testSqsClient } from '../support/sqs';

// C7 (design/04; ADR-009): REFUND entregue antes da BET, os dois pela fila no mesmo grupo (ordem do FIFO).
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'c7');
  app = await startApp({
    ...queues.env,
    OUTBOX_ENABLED: 'false',
    PENDING_BASE_DELAY_MS: '50',
    PENDING_MAX_DELAY_MS: '200',
    PENDING_MAX_ATTEMPTS: '1000',
    PENDING_WORKER_INTERVAL_MS: '100',
  });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

describe('C7: REFUND antes da referência', () => {
  test('REFUND → PENDING_REFERENCE → BET → o worker aplica o REFUND; saldo final = inicial', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const betExt = `bet-${newId()}`;
    const refund = newMessage(w, { kind: 'REFUND', referenceExternalTransactionId: betExt });
    const refundExt = (refund['data'] as { externalTransactionId: string }).externalTransactionId;
    await sendWagerMessage(sqs, queues.wagerUrl, refund);
    await pollUntil(async () => ((await txByExternal('provider-a', refundExt))?.status === 'PENDING_REFERENCE' ? true : undefined), {
      what: 'REFUND pendente',
    });

    await sendWagerMessage(sqs, queues.wagerUrl, newMessage(w, { externalTransactionId: betExt }));
    await pollUntil(async () => ((await txByExternal('provider-a', refundExt))?.status === 'PROCESSED' ? true : undefined), {
      timeoutMs: 20_000,
      what: 'REFUND aplicado pelo worker',
    });
    expect((await txByExternal('provider-a', betExt))?.status).toBe('PROCESSED');
    expect(await balanceOf(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  }, 40_000);
});
