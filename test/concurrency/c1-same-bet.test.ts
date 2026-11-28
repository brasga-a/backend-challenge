import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { createWalletHttp, submitWagerRetrying, wagerBody } from '../support/http';
import { metricDelta, readMetrics } from '../support/metrics';

// C1 (design/04; INV-I01): a mesma BET 50× em paralelo → 1 aplicada, 49 replays idênticos.
// Evidência do G6 (roadmap G6.4): delta de idempotent_replays_total = 49 e de wager_transactions_total = 1 (D5).
let app: RunningApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

describe('C1: mesma BET 50× em paralelo', () => {
  test('1 PROCESSED, 1 lançamento, 49 idempotentReplay com o mesmo transactionId e saldo', async () => {
    const w = await createWalletHttp(app.baseUrl, '1000.00');
    const body = wagerBody(w, { money: { amount: '25.00', currency: 'BRL' } });
    const key = `key-${newId()}`;

    const metricsBefore = await readMetrics(app.baseUrl);
    const responses = await Promise.all(Array.from({ length: 50 }, () => submitWagerRetrying(app.baseUrl, body, key)));
    const metricsAfter = await readMetrics(app.baseUrl);

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(49);
    const ids = new Set(responses.map((r) => r.body['transactionId']));
    expect(ids.size).toBe(1);
    for (const r of responses) {
      expect(r.body['status']).toBe('PROCESSED');
      expect(r.body['balance']).toEqual({ amount: '975.00', currency: 'BRL' });
      expect(r.body['idempotentReplay']).toBe(r.status === 200);
    }

    const sql = testDb();
    const [tx] = (await sql`select count(*)::int as n from wager_transactions where wallet_id = ${w.walletId} and kind = 'BET'`) as { n: number }[];
    expect(tx?.n).toBe(1);
    const [debits] = (await sql`select count(*)::int as n from wallet_ledger_entries where wallet_id = ${w.walletId} and direction = 'DEBIT'`) as {
      n: number;
    }[];
    expect(debits?.n).toBe(1);
    const [wallet] = (await sql`select balance_amount::text as a, version from wallets where id = ${w.walletId}`) as { a: string; version: number }[];
    expect(wallet).toEqual({ a: '975.00', version: 2 });
    // cada um dos 50 pedidos termina numa única resposta final (503 reenviado com a mesma key não é replay)
    expect(metricDelta(metricsBefore, metricsAfter, 'idempotent_replays_total', { source: 'http' })).toBe(49);
    expect(metricDelta(metricsBefore, metricsAfter, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'http' })).toBe(1);
    await assertLedgerConsistent(w.walletId);
  });
});
