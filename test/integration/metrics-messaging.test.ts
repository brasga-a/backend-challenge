import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { DeleteQueueCommand } from '@aws-sdk/client-sqs';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock, newId } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { inboxRow, newMessage } from '../support/messaging';
import { metricDelta, metricSum, metricValue, readMetrics } from '../support/metrics';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, sendWagerMessage, testSqsClient } from '../support/sqs';

// G6.2 (design/03; README §12): métricas da fila, da outbox e das pendências, com SQS e PostgreSQL reais.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'metricsmsg');
  // sem outbox aqui: senão este publisher publicaria os eventos do teste da fila apagada (a outbox é uma só)
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', SQS_RETRY_MAX_DELAY_S: '1', PENDING_BASE_DELAY_MS: '200', PENDING_WORKER_INTERVAL_MS: '200' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

const brl = (amount: string) => ({ amount, currency: 'BRL' });

/** Espera uma série chegar ao delta pedido (o consumer é assíncrono). */
async function waitDelta(before: Map<string, number>, name: string, labels: Record<string, string>, delta: number, timeoutMs = 15_000) {
  return pollUntil(
    async () => {
      const now = await readMetrics(app.baseUrl);
      return metricDelta(before, now, name, labels) >= delta ? now : undefined;
    },
    { timeoutMs, intervalMs: 200, what: `${name}${JSON.stringify(labels)} +${delta}` },
  );
}

describe('métricas da fila', () => {
  test('mensagem inválida → sqs_dlq_messages_total{reason=errorCode}', async () => {
    const before = await readMetrics(app.baseUrl);
    const marker = `lixo-${newId()}`;
    await sendWagerMessage(sqs, queues.wagerUrl, `{${marker}`, { groupId: 'g-metrics', dedupId: marker });
    await waitDelta(before, 'sqs_dlq_messages_total', { reason: 'VALIDATION_ERROR' }, 1);
  });

  test('lock segurado → retry (sqs_retries_total) e depois PROCESSED pela fila', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const before = await readMetrics(app.baseUrl);
    const lock = await holdWalletLock(w.walletId);
    const msg = newMessage(w);
    try {
      await sendWagerMessage(sqs, queues.wagerUrl, msg);
      await pollUntil(
        async () => (metricSum(await readMetrics(app.baseUrl), 'sqs_retries_total') > metricSum(before, 'sqs_retries_total') ? true : undefined),
        { timeoutMs: 15_000, what: 'sqs_retries_total +1' },
      );
    } finally {
      await lock.release();
    }
    const after = await waitDelta(before, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'sqs' }, 1);
    expect(metricDelta(before, after, 'wallet_lock_timeouts_total')).toBeGreaterThanOrEqual(1);
    expect(metricDelta(before, after, 'wager_processing_duration_seconds_count', { source: 'sqs', status: 'LOCK_TIMEOUT' })).toBeGreaterThanOrEqual(1);
    await assertLedgerConsistent(w.walletId);
  }, 30_000);

  test('mesmo messageId reentregue → inbox_duplicates_total e idempotent_replays_total{source="sqs"} (D6)', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const msg = newMessage(w);
    const messageId = msg['messageId'] as string;
    const before = await readMetrics(app.baseUrl);
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await pollUntil(async () => ((await inboxRow(messageId))?.processed_at ? true : undefined), { timeoutMs: 10_000, what: 'inbox processada' });
    // dedup do FIFO dura 5 min: outro dedupId simula a reentrega tardia do mesmo messageId
    await sendWagerMessage(sqs, queues.wagerUrl, msg, { dedupId: `${messageId}-again` });
    const after = await waitDelta(before, 'inbox_duplicates_total', {}, 1);
    expect(metricDelta(before, after, 'idempotent_replays_total', { source: 'sqs' })).toBe(1);
    expect(metricDelta(before, after, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'sqs' })).toBe(1);
    await assertLedgerConsistent(w.walletId);
  });

  test('wallet inexistente pela fila → wallet_not_found_total{source="sqs"}', async () => {
    const before = await readMetrics(app.baseUrl);
    await sendWagerMessage(sqs, queues.wagerUrl, newMessage({ walletId: newId(), playerId: newId() }));
    await waitDelta(before, 'wallet_not_found_total', { source: 'sqs' }, 1);
  });
});

describe('pendências e gauges', () => {
  test('REFUND antes da BET → pending_reference_transactions ≥ 1; resolução conta com source="worker"', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const betExt = `ext-${newId()}`;
    const before = await readMetrics(app.baseUrl);
    const refund = await submitWager(app.baseUrl, wagerBody(w, { kind: 'REFUND', money: brl('25.00'), referenceExternalTransactionId: betExt }));
    expect(refund.status).toBe(202);
    await pollUntil(
      async () => (metricValue(await readMetrics(app.baseUrl), 'pending_reference_transactions') >= 1 ? true : undefined),
      { timeoutMs: 8_000, what: 'gauge de pendências ≥ 1 (amostra de 5 s)' },
    );
    expect((await submitWager(app.baseUrl, wagerBody(w, { externalTransactionId: betExt, money: brl('25.00') }))).status).toBe(201);
    await waitDelta(before, 'wager_transactions_total', { kind: 'REFUND', status: 'PROCESSED', source: 'worker' }, 1);
    await assertLedgerConsistent(w.walletId);
  }, 30_000);

  test('fila de eventos apagada → outbox_publish_failures_total, outbox_pending_messages e outbox_lag_seconds > 0', async () => {
    const own = await createScopedQueues(sqs, 'metricsout');
    // a URL da fila é resolvida no boot; a fila some depois, e só então nascem os eventos da abertura
    const publisher = await startApp({ ...own.env, CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    await sqs.send(new DeleteQueueCommand({ QueueUrl: own.eventsUrl }));
    const w = await createWalletHttp(publisher.baseUrl, '100.00');
    try {
      const snapshot = await pollUntil(
        async () => {
          const m = await readMetrics(publisher.baseUrl);
          return metricValue(m, 'outbox_publish_failures_total') > 0 && metricValue(m, 'outbox_pending_messages') > 0 && metricValue(m, 'outbox_lag_seconds') > 0
            ? m
            : undefined;
        },
        { timeoutMs: 15_000, intervalMs: 250, what: 'falha de publicação e gauges da outbox' },
      );
      expect(metricValue(snapshot, 'outbox_pending_messages')).toBeGreaterThanOrEqual(1);
    } finally {
      await publisher.stop();
      await deleteRunQueues(sqs, own);
    }
    await assertLedgerConsistent(w.walletId);
  }, 40_000);

  test('instância sem pending worker nem outbox não amostra gauges', async () => {
    const own = await createScopedQueues(sqs, 'metricsnone');
    const plain = await startApp({ ...own.env, CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', OUTBOX_ENABLED: 'false' });
    try {
      await Bun.sleep(300);
      const m = await readMetrics(plain.baseUrl);
      expect(metricValue(m, 'outbox_pending_messages')).toBe(0);
      expect(plain.events('worker.started').some((e) => e['worker'] === 'metrics-sampler')).toBe(false);
    } finally {
      await plain.stop();
      await deleteRunQueues(sqs, own);
    }
  });
});
