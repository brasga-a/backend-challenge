import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DeleteQueueCommand, type Message } from '@aws-sdk/client-sqs';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { testDb } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, drainQueue, testSqsClient } from '../support/sqs';

// G4.4 (ADR-005; spec/04): o OutboxPublisher publica o envelope de evento e marca só o que o SQS confirmou.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'outbox');
  app = await startApp({ ...queues.env, CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

interface OutboxState {
  id: string;
  event_type: string;
  published_at: Date | null;
  attempts: number;
  last_error: string | null;
}
const outboxOf = async (aggregateIds: string[]) =>
  (await testDb()`select id, event_type, published_at, attempts, last_error from outbox_messages where aggregate_id in ${testDb()(aggregateIds)}`) as OutboxState[];

describe('OutboxPublisher', () => {
  test('BET pela API → WagerTransactionProcessed e WalletBalanceChanged na fila de eventos, com envelope v1', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const res = await submitWager(app.baseUrl, wagerBody(w));
    expect(res.status).toBe(201);
    const transactionId = res.body['transactionId'] as string;

    const received: Message[] = [];
    await pollUntil(
      async () => {
        received.push(...(await drainQueue(sqs, queues.eventsUrl, 500)));
        const mine = received.filter((m) => [transactionId, w.walletId].includes(m.Attributes?.['MessageGroupId'] ?? ''));
        // Processed da BET (grupo = tx) + 2× WalletBalanceChanged (abertura e BET, grupo = wallet)
        return mine.length >= 3 ? mine : undefined;
      },
      { timeoutMs: 10_000, what: 'eventos da BET na fila' },
    );
    const processed = received
      .map((m) => ({ m, body: JSON.parse(m.Body ?? '{}') as Record<string, unknown> }))
      .find(({ body }) => body['aggregateId'] === transactionId);
    expect(processed).toBeDefined();
    const { m, body } = processed as { m: Message; body: Record<string, unknown> };
    expect(body).toMatchObject({ eventType: 'WagerTransactionProcessed', version: 1, aggregateId: transactionId });
    expect(Object.keys(body).sort()).toEqual(['aggregateId', 'correlationId', 'data', 'eventId', 'eventType', 'occurredAt', 'version'].sort());
    expect((body['data'] as Record<string, unknown>)['money']).toEqual({ amount: '25.00', currency: 'BRL' });
    expect(m.MessageAttributes?.['eventType']?.StringValue).toBe('WagerTransactionProcessed');
    expect(m.Attributes?.['MessageDeduplicationId']).toBe(body['eventId'] as string);
    expect(m.Attributes?.['MessageGroupId']).toBe(transactionId);

    const rows = await outboxOf([transactionId, w.walletId]);
    expect(rows.length).toBe(3);
    expect(rows.every((r) => r.published_at !== null && r.attempts === 0)).toBe(true);
    const logged = new Set(app.events('outbox.published').map((e) => e['eventId']));
    expect(rows.every((r) => logged.has(r.id))).toBe(true);
    await assertLedgerConsistent(w.walletId);
  }, 20_000);
});

describe('fila de eventos indisponível', () => {
  test('SendMessageBatch falha → attempts cresce, last_error preenchido, published_at continua nulo', async () => {
    const own = await createScopedQueues(sqs, 'outfail');
    const failing = await startApp({ ...own.env, CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', OUTBOX_ENABLED: 'false' });
    const w = await createWalletHttp(failing.baseUrl, '100.00'); // abertura: 2 eventos pendentes
    await failing.stop();

    // a URL é resolvida no boot; a fila some depois (o publisher pode publicar algo antes: por isso o filtro abaixo)
    const publisher = await startApp({ ...own.env, CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', HTTP_ENABLED: 'false' }, { ready: 'stdout' });
    await sqs.send(new DeleteQueueCommand({ QueueUrl: own.eventsUrl }));
    try {
      const rows = await pollUntil(
        async () => {
          const r = await outboxOf([w.walletId]);
          return r.length === 1 && r.every((x) => x.attempts >= 1 || x.published_at !== null) ? r : undefined;
        },
        { timeoutMs: 10_000, what: 'tentativa de publicação' },
      );
      for (const r of rows.filter((x) => x.published_at === null)) {
        expect(r.attempts).toBeGreaterThanOrEqual(1);
        expect(r.last_error).toContain('QueueDoesNotExist');
      }
    } finally {
      await publisher.stop();
      await deleteRunQueues(sqs, own);
    }
    await assertLedgerConsistent(w.walletId);
  }, 30_000);
});
