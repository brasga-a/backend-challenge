import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { testDb } from '../support/db';
import { createWalletHttp } from '../support/http';
import { balanceOf, newMessage, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';

// C8 (design/04; INV-M02): todas as instâncias morrem com mensagens em voo e outbox pendente; ao subir, tudo drena.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
const running: RunningApp[] = [];
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'c8');
});
afterAll(async () => {
  await Promise.all(running.map((a) => a.stop()));
  await deleteRunQueues(sqs, queues);
});

async function pendingOutboxOf(walletIds: string[]): Promise<number> {
  const sql = testDb();
  const [row] = (await sql`
    select count(*)::int as n from outbox_messages o
     where o.published_at is null
       and (o.aggregate_id in ${sql(walletIds)} or o.aggregate_id in (select id from wager_transactions where wallet_id in ${sql(walletIds)}))
  `) as { n: number }[];
  return row?.n ?? 0;
}

describe('C8: reinício do serviço', () => {
  test('SIGKILL nas 3 instâncias no meio do trabalho → 3 novas sobem → fila e outbox drenam, cada mensagem aplicada uma vez', async () => {
    // 1ª rodada sem publisher: a outbox fica certamente pendente na hora do crash
    const first = await Promise.all([0, 1, 2].map(() => startApp({ ...queues.env, OUTBOX_ENABLED: 'false' })));
    running.push(...first);
    const [api] = first;
    if (!api) throw new Error('apps não subiram');
    const wallets = await Promise.all(Array.from({ length: 3 }, () => createWalletHttp(api.baseUrl, '100.00')));
    const walletIds = wallets.map((w) => w.walletId);
    await Promise.all(
      wallets.flatMap((w) => Array.from({ length: 20 }, () => sendWagerMessage(sqs, queues.wagerUrl, newMessage(w, { money: { amount: '1.00', currency: 'BRL' } })))),
    );
    // espera algum trabalho acontecer e mata no meio
    await pollUntil(
      async () => {
        const counts = await Promise.all(walletIds.map((id) => txCount(id, 'BET')));
        return counts.reduce((a, b) => a + b, 0) >= 5 ? true : undefined;
      },
      { what: 'algumas apostas aplicadas' },
    );
    await Promise.all(first.map((a) => a.kill('SIGKILL')));
    const before = (await Promise.all(walletIds.map((id) => txCount(id, 'BET')))).reduce((a, b) => a + b, 0);
    console.log(`C8: aplicadas antes do crash: ${before} de 60; outbox pendente: ${await pendingOutboxOf(walletIds)}`);
    expect(await pendingOutboxOf(walletIds)).toBeGreaterThan(0);

    const second = await Promise.all([0, 1, 2].map(() => startApp({ ...queues.env })));
    running.push(...second);
    await pollUntil(
      async () => {
        const d = await queueDepth(sqs, queues.wagerUrl);
        const counts = await Promise.all(walletIds.map((id) => txCount(id, 'BET')));
        const done = d.visible === 0 && d.inFlight === 0 && counts.every((n) => n === 20) && (await pendingOutboxOf(walletIds)) === 0;
        return done ? true : undefined;
      },
      { timeoutMs: 45_000, intervalMs: 200, what: 'fila e outbox drenadas, 60 apostas aplicadas' },
    );
    for (const w of wallets) expect(await balanceOf(w.walletId)).toBe('80.00');
    const dlq = await queueDepth(sqs, queues.dlqUrl);
    expect(dlq.visible + dlq.inFlight).toBe(0);
    await assertLedgerConsistent(...walletIds);
  }, 60_000);
});
