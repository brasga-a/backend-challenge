import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { createWalletHttp } from '../support/http';
import { newMessage, txCount } from '../support/messaging';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';

// Flags de boot (design/02 § Processos e flags; plano do G4, D6).
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'flags');
});
afterAll(async () => {
  await deleteRunQueues(sqs, queues);
});

describe('flags de boot', () => {
  test('HTTP_ENABLED=false: a porta não abre e a prontidão sai no stdout com os papéis', async () => {
    const app = await startApp({ ...queues.env, HTTP_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' }, { ready: 'stdout' });
    try {
      const ready = app.events('ready')[0];
      expect(ready?.['roles']).toEqual({ http: false, consumer: false, outbox: true, pendingWorker: false });
      expect(await fetch(`${app.baseUrl}/health/live`).then(() => 'abriu', () => 'fechada')).toBe('fechada');
      expect(app.events('worker.started').map((e) => e['worker'])).toEqual(['outbox-publisher', 'metrics-sampler']); // sampler de gauges do G6 (D10)
    } finally {
      await app.stop();
    }
  }, 30_000);

  test('CONSUMER_ENABLED=false: a mensagem fica na fila', async () => {
    const app = await startApp({ ...queues.env, CONSUMER_ENABLED: 'false' });
    try {
      const w = await createWalletHttp(app.baseUrl, '100.00');
      await sendWagerMessage(sqs, queues.wagerUrl, newMessage(w));
      await Bun.sleep(3_000);
      expect((await queueDepth(sqs, queues.wagerUrl)).visible).toBe(1);
      expect(await txCount(w.walletId, 'BET')).toBe(0);
      expect(app.events('worker.started').map((e) => e['worker'])).toEqual(['outbox-publisher', 'pending-reference-worker', 'metrics-sampler']);
      await assertLedgerConsistent(w.walletId);
    } finally {
      await app.stop();
    }
  }, 30_000);

  test('fila de entrada inexistente com o consumer ligado: o boot falha com mensagem clara', async () => {
    const app = await startApp({ ...queues.env, SQS_WAGER_QUEUE_NAME: 'nao-existe.fifo' }, { ready: 'none' });
    const code = await app.proc.exited;
    expect(code).not.toBe(0);
    expect(app.output()).toContain('nao-existe.fifo');
  }, 30_000);
});
