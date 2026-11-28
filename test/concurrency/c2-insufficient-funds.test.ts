import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { testDb } from '../support/db';
import { createWalletHttp, submitWagerRetrying, wagerBody } from '../support/http';

// C2 (design/04; INV-F02, INV-C01): saldo 100.00 e duas BETs de 80.00 em paralelo → só uma passa.
let app: RunningApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

describe('C2: 100.00 e 2× BET 80.00 em paralelo', () => {
  test('1 PROCESSED, 1 REJECTED INSUFFICIENT_FUNDS, saldo 20.00, 1 DEBIT', async () => {
    for (let round = 0; round < 5; round++) {
      const w = await createWalletHttp(app.baseUrl, '100.00');
      const responses = await Promise.all([
        submitWagerRetrying(app.baseUrl, wagerBody(w, { money: { amount: '80.00', currency: 'BRL' } })),
        submitWagerRetrying(app.baseUrl, wagerBody(w, { money: { amount: '80.00', currency: 'BRL' } })),
      ]);
      const byStatus = responses.map((r) => ({ status: r.status, tx: r.body['status'], code: r.body['failureCode'] }));
      expect(byStatus).toContainEqual({ status: 201, tx: 'PROCESSED', code: null });
      expect(byStatus).toContainEqual({ status: 422, tx: 'REJECTED', code: 'INSUFFICIENT_FUNDS' });
      const rejected = responses.find((r) => r.status === 422);
      expect(rejected?.body['balance']).toEqual({ amount: '20.00', currency: 'BRL' });

      const sql = testDb();
      const [wallet] = (await sql`select balance_amount::text as a from wallets where id = ${w.walletId}`) as { a: string }[];
      expect(wallet?.a).toBe('20.00');
      const [debits] = (await sql`select count(*)::int as n from wallet_ledger_entries where wallet_id = ${w.walletId} and direction = 'DEBIT'`) as {
        n: number;
      }[];
      expect(debits?.n).toBe(1);
      await assertLedgerConsistent(w.walletId);
    }
  });
});
