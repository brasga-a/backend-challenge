// G8 F5 (revisão B M1): uma wallet travada não pode esgotar o pool e derrubar as outras wallets nem o
// /health/ready da instância. O repro r4 da revisão B virou este teste.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { createScopedQueues, deleteRunQueues, type RunQueues, testSqsClient } from '../support/sqs';

const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'g8-pool');
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', CONSUMER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

test('20 requests numa wallet travada: a wallet fria segue 201 e o /health/ready segue 200', async () => {
  const hot = await createWalletHttp(app.baseUrl, '1000.00');
  const cold = await createWalletHttp(app.baseUrl, '1000.00');
  await submitWager(app.baseUrl, wagerBody(cold, { money: { amount: '1.00', currency: 'BRL' } })); // aquece token/JWKS

  const lock = await holdWalletLock(hot.walletId); // outra instância segurando a wallet
  const hotCalls = Array.from({ length: 20 }, () => submitWager(app.baseUrl, wagerBody(hot)));
  await Bun.sleep(100);
  const coldCalls = Array.from({ length: 5 }, () => submitWager(app.baseUrl, wagerBody(cold)));
  const ready = fetch(`${app.baseUrl}/health/ready`).then((r) => r.status);
  const coldResults = await Promise.all(coldCalls);
  const readyStatus = await ready;
  const hotResults = await Promise.all(hotCalls);
  await lock.release();

  expect(coldResults.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
  expect(readyStatus).toBe(200);
  // a wallet quente só recebe 503 retryable (LOCK_TIMEOUT), nunca outro erro
  for (const r of hotResults) {
    expect(r.status).toBe(503);
    expect((r.body['error'] as { code: string; retryable: boolean }).retryable).toBe(true);
  }
  await assertLedgerConsistent(hot.walletId, cold.walletId);
}, 30_000);
