import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { testDb } from '../support/db';
import { createWalletHttp, submitWagerRetrying, wagerBody } from '../support/http';
import { isolateOutbox, outboxIds, pendingOutbox } from '../support/outbox';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, drainQueue, testSqsClient } from '../support/sqs';

// C6 (design/04; plano do G4, D7 e D8): dois publishers sobre a mesma outbox, 200 eventos de 100 BETs reais.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'c6');
});
afterAll(async () => {
  await deleteRunQueues(sqs, queues);
});

describe('C6: dois publishers', () => {
  test('cada eventId chega ≥ 1 vez e nenhum é publicado pelos dois processos', async () => {
    const api = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    const wallets = await Promise.all(Array.from({ length: 10 }, () => createWalletHttp(api.baseUrl, '100.00')));
    const responses = await Promise.all(
      wallets.flatMap((w) => Array.from({ length: 10 }, () => submitWagerRetrying(api.baseUrl, wagerBody(w, { money: { amount: '1.00', currency: 'BRL' } })))),
    );
    expect(responses.every((r) => r.status === 201)).toBe(true);
    await api.stop();

    const walletIds = wallets.map((w) => w.walletId);
    const txIds = ((await testDb()`select id from wager_transactions where wallet_id in ${testDb()(walletIds)}`) as { id: string }[]).map((r) => r.id);
    const aggregates = [...walletIds, ...txIds];
    const all = new Set(await outboxIds(aggregates));
    expect(all.size).toBe(220); // 200 das BETs + 20 das aberturas
    const restore = await isolateOutbox(aggregates);
    try {
      const only = { CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', HTTP_ENABLED: 'false' };
      const [p1, p2] = await Promise.all([
        startApp({ ...queues.env, ...only }, { ready: 'stdout' }),
        startApp({ ...queues.env, ...only }, { ready: 'stdout' }),
      ]);
      try {
        await pollUntil(async () => ((await pendingOutbox(aggregates)).length === 0 ? true : undefined), {
          timeoutMs: 30_000,
          what: 'outbox drenada',
        });
      } finally {
        await Promise.all([p1.stop(), p2.stop()]);
      }
      const s1 = p1.events('outbox.published').map((e) => e['eventId'] as string).filter((id) => all.has(id));
      const s2 = p2.events('outbox.published').map((e) => e['eventId'] as string).filter((id) => all.has(id));
      console.log(`C6: publicados por processo: ${s1.length} e ${s2.length}`);
      const set1 = new Set(s1);
      expect(s1.length).toBe(set1.size); // sem republicação dentro do mesmo processo
      expect(s2.filter((id) => set1.has(id))).toEqual([]); // nenhum claim concorrente duplicado
      expect(new Set([...s1, ...s2])).toEqual(all);

      const received = new Set(
        (await drainQueue(sqs, queues.eventsUrl, 3_000)).map((m) => (JSON.parse(m.Body ?? '{}') as { eventId: string }).eventId),
      );
      for (const id of all) expect(received.has(id)).toBe(true);
    } finally {
      await restore();
    }
    await assertLedgerConsistent(...walletIds);
  }, 60_000);
});
