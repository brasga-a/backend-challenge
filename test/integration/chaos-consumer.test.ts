// G8 F3/F4: consumer SQS com o banco fora (revisão B G3, revisão A M4) e ordem do grupo depois de um retry
// (revisão A M1). O repro r3 da revisão B e o teste "ordem FIFO" da revisão A viraram estes testes.
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { afterAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock } from '../support/db';
import { type FaultProxy, startProxy } from '../support/fault-proxy';
import { createWalletHttp } from '../support/http';
import { balanceOf, newMessage, txByExternal } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { createScopedQueues, deleteRunQueues, drainQueue, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';
import { requireEnv } from '../support/test-env';

const sqs = testSqsClient();
const cleanup: Array<() => Promise<unknown>> = [];
afterAll(async () => {
  for (const step of cleanup.reverse()) await step().catch(() => undefined);
});

async function terminal(ext: string) {
  return pollUntil(
    async () => {
      const row = await txByExternal('provider-a', ext);
      return row && row.status !== 'PENDING_REFERENCE' ? row : undefined;
    },
    { timeoutMs: 40_000, what: `tx ${ext} terminal` },
  );
}

const extOf = (m: Record<string, unknown>) => (m['data'] as { externalTransactionId: string }).externalTransactionId;

describe('G8 F3: PostgreSQL fora com mensagens na fila (revisão B G3)', () => {
  test('o consumer pausa em vez de gastar tentativas: nada vai para a DLQ e tudo é processado na volta', async () => {
    const queues = await createScopedQueues(sqs, 'g8-outage');
    cleanup.push(() => deleteRunQueues(sqs, queues));
    const url = new URL(requireEnv('DATABASE_URL'));
    let proxy: FaultProxy = await startProxy(Number(url.port), '127.0.0.1');
    const proxyPort = proxy.port;
    cleanup.push(() => proxy.close());
    const viaProxy = new URL(url.toString());
    viaProxy.hostname = '127.0.0.1';
    viaProxy.port = String(proxyPort);
    // backoff curto (teto 2 s, só em teste): sem a pausa, 5 recebimentos se esgotam em ~15 s e o redrive manda tudo à DLQ
    const app: RunningApp = await startApp({
      ...queues.env,
      DATABASE_URL: viaProxy.toString(),
      SQS_RETRY_MAX_DELAY_S: '2',
      OUTBOX_ENABLED: 'false',
      PENDING_WORKER_ENABLED: 'false',
    });
    cleanup.push(() => app.stop());

    const wallets = [];
    for (let i = 0; i < 3; i++) wallets.push(await createWalletHttp(app.baseUrl, '100.00'));
    await proxy.close(); // PostgreSQL "fora" para a app
    const messages = wallets.map((w) => newMessage(w, { money: { amount: '10.00', currency: 'BRL' } }));
    for (const m of messages) await sendWagerMessage(sqs, queues.wagerUrl, m);

    await Bun.sleep(25_000);
    expect((await queueDepth(sqs, queues.dlqUrl)).visible).toBe(0);
    expect(app.events('consumer.paused_database_unavailable').length).toBeGreaterThan(0);

    proxy = await startProxy(Number(url.port), '127.0.0.1', proxyPort); // volta
    for (const m of messages) expect((await terminal(extOf(m))).status).toBe('PROCESSED');
    expect(await drainQueue(sqs, queues.dlqUrl, 1_000)).toEqual([]);
    for (const w of wallets) {
      expect(await balanceOf(w.walletId)).toBe('90.00');
      await assertLedgerConsistent(w.walletId);
    }
  }, 90_000);
});

describe('G8 F4: ordem do grupo depois de um retry (revisão A M1)', () => {
  test('BET1 e BET2 do mesmo grupo e lote, BET1 com LOCK_TIMEOUT: BET1 ganha o saldo, como na ordem da fila', async () => {
    const queues = await createScopedQueues(sqs, 'g8-order');
    cleanup.push(() => deleteRunQueues(sqs, queues));
    const app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    cleanup.push(() => app.stop());

    const w = await createWalletHttp(app.baseUrl, '100.00');
    const bet1 = newMessage(w, { money: { amount: '80.00', currency: 'BRL' } });
    const bet2 = newMessage(w, { money: { amount: '80.00', currency: 'BRL' } });
    const lock = await holdWalletLock(w.walletId); // BET1 cai em LOCK_TIMEOUT (2 s) e volta com backoff
    await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl: queues.wagerUrl,
        Entries: [bet1, bet2].map((m, i) => ({
          Id: `b${i}`,
          MessageBody: JSON.stringify(m),
          MessageGroupId: w.walletId,
          MessageDeduplicationId: m['messageId'] as string,
        })),
      }),
    );
    setTimeout(() => void lock.release(), 3_500);

    const r1 = await terminal(extOf(bet1));
    const r2 = await terminal(extOf(bet2));
    expect(r1.status).toBe('PROCESSED');
    expect(r2.status).toBe('REJECTED');
    expect(r2.failure_code).toBe('INSUFFICIENT_FUNDS');
    expect(await balanceOf(w.walletId)).toBe('20.00');
    await assertLedgerConsistent(w.walletId);
  }, 60_000);
});
