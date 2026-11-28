import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock, newId, testDb } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { balanceOf, messageData, newMessage, txCount } from '../support/messaging';
import { isolateOutbox, pendingOutbox } from '../support/outbox';
import { pollUntil } from '../support/poll';
import {
  type RunQueues,
  createScopedQueues,
  deleteRunQueues,
  drainQueue,
  queueDepth,
  sendWagerMessage,
  testSqsClient,
  wagerMessage,
} from '../support/sqs';

// G4.7: cenários que cruzam consumer, inbox, publisher e worker (README §13 Integração).
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
const fast = { PENDING_BASE_DELAY_MS: '50', PENDING_MAX_DELAY_MS: '200', PENDING_WORKER_INTERVAL_MS: '100', SQS_RETRY_MAX_DELAY_S: '1' };
const apps: RunningApp[] = [];
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'flows');
});
afterAll(async () => {
  await Promise.all(apps.map((a) => a.stop()));
  await deleteRunQueues(sqs, queues);
});
async function app(overrides: Record<string, string> = {}, ready: 'http' | 'stdout' = 'http') {
  const a = await startApp({ ...queues.env, ...fast, ...overrides }, { ready });
  apps.push(a);
  return a;
}
async function queueEmpty(timeoutMs = 15_000) {
  await pollUntil(
    async () => {
      const d = await queueDepth(sqs, queues.wagerUrl);
      return d.visible === 0 && d.inFlight === 0 ? true : undefined;
    },
    { timeoutMs, what: 'fila de entrada vazia' },
  );
}
const brl = (amount: string) => ({ amount, currency: 'BRL' });

describe('integração cruzada', () => {
  test('redelivery concorrente: o mesmo messageId em duas instâncias ao mesmo tempo → aplica uma vez', async () => {
    const a = await app({ OUTBOX_ENABLED: 'false' });
    const b = await app({ OUTBOX_ENABLED: 'false' });
    try {
      const w = await createWalletHttp(a.baseUrl, '100.00');
      const msg = newMessage(w);
      // grupos diferentes para as duas cópias saírem em paralelo (no FIFO o mesmo grupo é sequencial)
      await Promise.all([
        sendWagerMessage(sqs, queues.wagerUrl, msg, { groupId: `${w.walletId}-1`, dedupId: `${msg['messageId'] as string}-1` }),
        sendWagerMessage(sqs, queues.wagerUrl, msg, { groupId: `${w.walletId}-2`, dedupId: `${msg['messageId'] as string}-2` }),
      ]);
      await queueEmpty();
      const acks = [...a.events('consumer.acked'), ...b.events('consumer.acked')].filter((e) => e['messageId'] === msg['messageId']);
      expect(acks).toHaveLength(2);
      expect(acks.filter((e) => e['replay'] === true)).toHaveLength(1);
      expect(await txCount(w.walletId, 'BET')).toBe(1);
      expect(await balanceOf(w.walletId)).toBe('75.00');
      await assertLedgerConsistent(w.walletId);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  }, 30_000);

  test('retry → sucesso: dois recebimentos com LOCK_TIMEOUT, aplicada no terceiro, nada na DLQ', async () => {
    const a = await app({ OUTBOX_ENABLED: 'false' });
    try {
      const w = await createWalletHttp(a.baseUrl, '100.00');
      const lock = await holdWalletLock(w.walletId);
      const msg = newMessage(w);
      await sendWagerMessage(sqs, queues.wagerUrl, msg);
      await pollUntil(
        async () => (a.events('consumer.retry_scheduled').filter((e) => e['messageId'] === msg['messageId']).length >= 2 ? true : undefined),
        { timeoutMs: 20_000, what: 'dois retries' },
      );
      await lock.release();
      await queueEmpty(20_000);
      expect(await txCount(w.walletId, 'BET')).toBe(1);
      const dlq = await drainQueue(sqs, queues.dlqUrl, 500);
      expect(dlq.some((m) => (m.Body ?? '').includes(msg['messageId'] as string))).toBe(false);
      await assertLedgerConsistent(w.walletId);
    } finally {
      await a.stop();
    }
  }, 40_000);

  test('publishers concorrentes: dois processos, nenhum eventId publicado pelos dois', async () => {
    const api = await app({ OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    const wallets = await Promise.all(Array.from({ length: 3 }, () => createWalletHttp(api.baseUrl, '100.00')));
    const txIds: string[] = [];
    for (const w of wallets) {
      for (let i = 0; i < 3; i++) txIds.push((await submitWager(api.baseUrl, wagerBody(w, { money: brl('1.00') }))).body['transactionId'] as string);
    }
    await api.stop();
    const aggregates = [...wallets.map((w) => w.walletId), ...txIds];
    const restore = await isolateOutbox(aggregates);
    try {
      const only = { CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', HTTP_ENABLED: 'false' };
      const [p1, p2] = await Promise.all([app(only, 'stdout'), app(only, 'stdout')]);
      if (!p1 || !p2) throw new Error('publishers não subiram');
      await pollUntil(async () => ((await pendingOutbox(aggregates)).length === 0 ? true : undefined), { what: 'outbox drenada' });
      const s1 = new Set(p1.events('outbox.published').map((e) => e['eventId'] as string));
      const s2 = new Set(p2.events('outbox.published').map((e) => e['eventId'] as string));
      expect([...s1].filter((id) => s2.has(id))).toEqual([]);
      await Promise.all([p1.stop(), p2.stop()]);
    } finally {
      await restore();
    }
    await assertLedgerConsistent(...wallets.map((w) => w.walletId));
  }, 40_000);

  test('restart: com tudo parado, mensagens na fila e outbox pendente drenam quando uma instância sobe', async () => {
    const api = await app({ OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    const w = await createWalletHttp(api.baseUrl, '100.00');
    const bet = await submitWager(api.baseUrl, wagerBody(w, { money: brl('10.00') }));
    await api.stop();
    for (let i = 0; i < 3; i++) await sendWagerMessage(sqs, queues.wagerUrl, newMessage(w, { money: brl('5.00') }));
    expect(bet.status).toBe(201);
    const back = await app();
    try {
      await queueEmpty();
      await pollUntil(
        async () => {
          const rows = (await testDb()`select count(*)::int as n from outbox_messages o
                                        where o.published_at is null
                                          and (o.aggregate_id = ${w.walletId}
                                               or o.aggregate_id in (select id from wager_transactions where wallet_id = ${w.walletId}))`) as { n: number }[];
          return rows[0]?.n === 0 ? true : undefined;
        },
        { timeoutMs: 15_000, what: 'outbox da wallet drenada' },
      );
      expect(await balanceOf(w.walletId)).toBe('75.00');
    } finally {
      await back.stop();
    }
    await assertLedgerConsistent(w.walletId);
  }, 40_000);

  test('reversão paralela (INV-F09): REFUND por HTTP e ROLLBACK pela fila da mesma BET → 1 reversão, 1 crédito', async () => {
    const a = await app({ OUTBOX_ENABLED: 'false' });
    try {
      const w = await createWalletHttp(a.baseUrl, '100.00');
      const betExt = `bet-${newId()}`;
      expect((await submitWager(a.baseUrl, wagerBody(w, { externalTransactionId: betExt }))).status).toBe(201);
      const rollback = wagerMessage(`msg-${newId()}`, messageData(w, { kind: 'ROLLBACK', referenceExternalTransactionId: betExt }));
      const [http] = await Promise.all([
        submitWager(a.baseUrl, wagerBody(w, { kind: 'REFUND', referenceExternalTransactionId: betExt })),
        sendWagerMessage(sqs, queues.wagerUrl, rollback),
      ]);
      expect([201, 422]).toContain(http?.status ?? 0);
      await queueEmpty();
      const rows = (await testDb()`select status::text as status, failure_code from wager_transactions
                                    where wallet_id = ${w.walletId} and kind in ('REFUND', 'ROLLBACK') order by status`) as {
        status: string;
        failure_code: string | null;
      }[];
      expect(rows).toEqual([
        { status: 'PROCESSED', failure_code: null },
        { status: 'REJECTED', failure_code: 'ALREADY_REVERSED' },
      ]);
      const [credits] = (await testDb()`select count(*)::int as n from wallet_ledger_entries e join wager_transactions t on t.id = e.transaction_id
                                         where e.wallet_id = ${w.walletId} and t.kind in ('REFUND', 'ROLLBACK')`) as { n: number }[];
      expect(credits?.n).toBe(1);
      expect(await balanceOf(w.walletId)).toBe('100.00');
      await assertLedgerConsistent(w.walletId);
    } finally {
      await a.stop();
    }
  }, 30_000);

  test('reversão paralela antes da BET: REFUND (HTTP) e ROLLBACK (fila) pendentes → BET → o worker aplica só um', async () => {
    const a = await app({ OUTBOX_ENABLED: 'false', PENDING_MAX_ATTEMPTS: '1000' });
    try {
      const w = await createWalletHttp(a.baseUrl, '100.00');
      const betExt = `bet-${newId()}`;
      const rollback = wagerMessage(`msg-${newId()}`, messageData(w, { kind: 'ROLLBACK', referenceExternalTransactionId: betExt }));
      const [http] = await Promise.all([
        submitWager(a.baseUrl, wagerBody(w, { kind: 'REFUND', referenceExternalTransactionId: betExt })),
        sendWagerMessage(sqs, queues.wagerUrl, rollback),
      ]);
      expect(http?.status).toBe(202);
      await queueEmpty();
      expect((await submitWager(a.baseUrl, wagerBody(w, { externalTransactionId: betExt }))).status).toBe(201);
      await pollUntil(
        async () => {
          const rows = (await testDb()`select status::text as status from wager_transactions
                                        where wallet_id = ${w.walletId} and kind in ('REFUND', 'ROLLBACK') and status = 'PENDING_REFERENCE'`) as unknown[];
          return rows.length === 0 ? true : undefined;
        },
        { what: 'pendências resolvidas pelo worker' },
      );
      const rows = (await testDb()`select status::text as status, failure_code from wager_transactions
                                    where wallet_id = ${w.walletId} and kind in ('REFUND', 'ROLLBACK') order by status`) as {
        status: string;
        failure_code: string | null;
      }[];
      expect(rows).toEqual([
        { status: 'PROCESSED', failure_code: null },
        { status: 'REJECTED', failure_code: 'ALREADY_REVERSED' },
      ]);
      expect(await balanceOf(w.walletId)).toBe('100.00');
      await assertLedgerConsistent(w.walletId);
    } finally {
      await a.stop();
    }
  }, 30_000);
});
