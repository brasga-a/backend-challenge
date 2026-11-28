import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { getToken } from '../support/auth';
import { newId } from '../support/db';
import { call, createWalletHttp, wagerBody } from '../support/http';
import { newMessage } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, sendWagerMessage, testSqsClient } from '../support/sqs';

// G6.1 (design/03; README §12): logs JSON com ids de correlação e sem dados sensíveis.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'logging');
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', INSTANCE_ID: 'logging-test' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

function jsonLines(): Record<string, unknown>[] {
  return app
    .output()
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('logs estruturados', () => {
  test('toda linha da app é JSON do pino com level em texto e instanceId', () => {
    const lines = app.output().split('\n').filter((l) => l.trim().length > 0);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(['debug', 'info', 'warn', 'error', 'fatal']).toContain(parsed['level'] as string);
      expect(parsed['instanceId']).toBe('logging-test');
      expect(typeof parsed['msg']).toBe('string');
    }
  });

  test('HTTP: correlationId do header em todas as linhas do request; wager.decided com ids; sem token nem valores', async () => {
    const w = await createWalletHttp(app.baseUrl, '500.00');
    const correlationId = `corr-g6-${newId()}`;
    const token = await getToken('provider-a');
    const body = wagerBody(w, { money: { amount: '73.19', currency: 'BRL' } });
    const res = await call(
      app.baseUrl,
      'POST',
      '/wagering/transactions',
      body,
      { 'Idempotency-Key': `key-${newId()}`, 'X-Correlation-Id': correlationId, authorization: `Bearer ${token}` },
    );
    expect(res.status).toBe(201);
    const transactionId = res.body['transactionId'];

    const decided = await pollUntil(
      async () => app.events('wager.decided').find((e) => e['correlationId'] === correlationId),
      { timeoutMs: 5_000, what: 'linha wager.decided do request' },
    );
    expect(decided).toMatchObject({
      level: 'info',
      source: 'http',
      transactionId,
      walletId: w.walletId,
      providerId: 'provider-a',
      kind: 'BET',
      status: 'PROCESSED',
      failureCode: null,
      replay: false,
    });
    expect(typeof decided['durationMs']).toBe('number');

    const output = app.output();
    expect(output).not.toContain(token);
    expect(output).not.toContain('Bearer');
    expect(output).not.toContain('73.19');
    expect(output).not.toContain('426.81'); // saldo resultante
    await assertLedgerConsistent(w.walletId);
  });

  test('SQS: linhas do consumer e wager.decided com messageId e correlationId = messageId', async () => {
    const w = await createWalletHttp(app.baseUrl, '200.00');
    const msg = newMessage(w, { money: { amount: '61.37', currency: 'BRL' } });
    const messageId = msg['messageId'] as string;
    await sendWagerMessage(sqs, queues.wagerUrl, msg);

    const acked = await pollUntil(
      async () => app.events('consumer.acked').find((e) => e['messageId'] === messageId),
      { timeoutMs: 10_000, what: `consumer.acked de ${messageId}` },
    );
    expect(acked['correlationId']).toBe(messageId);
    const decided = app.events('wager.decided').find((e) => e['correlationId'] === messageId);
    expect(decided).toMatchObject({ source: 'sqs', messageId, walletId: w.walletId, providerId: 'provider-a', status: 'PROCESSED' });
    expect(app.output()).not.toContain('61.37');
    await assertLedgerConsistent(w.walletId);
  });

  test('nenhuma linha carrega campos sensíveis em claro', () => {
    for (const line of jsonLines()) {
      for (const key of ['authorization', 'token', 'money', 'amount', 'balance', 'body', 'payload']) {
        if (key in line) expect(line[key]).toBe('[REDACTED]');
      }
    }
  });
});
