import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Money } from '../../src/shared/money';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newDbConnection, testDb } from '../support/db';
import {
  createWalletHttp,
  type JsonResponse,
  submitWager,
  submitWagerRetrying,
  transientRetries,
  type WalletRef,
  wagerBody,
} from '../support/http';

// C3 (design/04; INV-C02): wallets distintas não se bloqueiam.
// Em (a) são 200 requests simultâneos contra um pool de 10 conexões com acquireTimeout de 1,5 s: parte pode
// receber 503 TRANSIENT_UNAVAILABLE (ADR-010, retryable). O cliente reenvia com a mesma key, como o contrato
// manda, e o teste exige que cada operação tenha sido aplicada exatamente uma vez.
let app: RunningApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

const brl = (amount: string) => ({ amount, currency: 'BRL' });

describe('C3: wallets distintas', () => {
  test('(a) 20 wallets × 10 operações paralelas: todas aplicadas e consistentes', async () => {
    const wallets = await Promise.all(Array.from({ length: 20 }, () => createWalletHttp(app.baseUrl, '100.00')));
    const ops = wallets.flatMap((w) =>
      Array.from({ length: 10 }, (_, i) =>
        submitWagerRetrying(app.baseUrl, wagerBody(w, i % 2 === 0 ? { money: brl('3.00') } : { kind: 'WIN', money: brl('2.00') })),
      ),
    );
    const responses = await Promise.all(ops);
    console.log(`C3(a): 200 operações, ${transientRetries.count} reenvios após 503 (pool) com a mesma key`);
    expect(responses.map((r) => r.status).filter((s) => s !== 201)).toEqual([]);

    // 100.00 − 5 × 3.00 + 5 × 2.00 = 95.00, calculado com Money (nada de number com dinheiro)
    let expected = Money.from(brl('100.00'));
    for (let i = 0; i < 5; i++) expected = expected.subtract(Money.from(brl('3.00'))).add(Money.from(brl('2.00')));
    const sql = testDb();
    const ids = wallets.map((w) => w.walletId);
    const rows = (await sql`select id, balance_amount::text as a, version from wallets where id in ${sql(ids)}`) as {
      id: string;
      a: string;
      version: number;
    }[];
    expect(rows).toHaveLength(20);
    for (const row of rows) {
      expect(row.a).toBe(expected.toJSON().amount);
      expect(row.version).toBe(11);
    }
    await assertLedgerConsistent(...ids);
  });

  test('(b) com o FOR UPDATE da wallet A preso, as operações na wallet B terminam antes de soltar A', async () => {
    const a = await createWalletHttp(app.baseUrl, '100.00');
    const b = await createWalletHttp(app.baseUrl, '100.00');
    const holder = newDbConnection();
    let release: () => void = () => undefined;
    const released = new Promise<void>((r) => {
      release = r;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const holding = holder.begin(async (tx) => {
      await tx`select id from wallets where id = ${a.walletId} for update`;
      locked();
      await released; // sincronização explícita (R15): A só é solto quando o teste mandar
    });

    try {
      await isLocked;
      let aSettled = false;
      const onA = submitWager(app.baseUrl, wagerBody(a, { money: brl('1.00') })).finally(() => {
        aSettled = true;
      });
      const started = performance.now();
      const onB: JsonResponse[] = await Promise.all(
        Array.from({ length: 5 }, () => submitWager(app.baseUrl, wagerBody(b as WalletRef, { money: brl('1.00') }))),
      );
      const elapsed = performance.now() - started;

      expect(onB.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      expect(aSettled).toBe(false); // A continua esperando o lock: B não dependeu dele
      expect(elapsed).toBeLessThan(1_500); // bem abaixo do lock_timeout de 2 s

      release();
      const resA = await onA;
      expect(resA.status).toBe(201);
    } finally {
      release();
      await holding;
      await holder.close();
    }
    const sql = testDb();
    const rows = (await sql`select id, balance_amount::text as a from wallets where id in ${sql([a.walletId, b.walletId])}`) as {
      id: string;
      a: string;
    }[];
    expect(Object.fromEntries(rows.map((r) => [r.id, r.a]))).toEqual({ [a.walletId]: '99.00', [b.walletId]: '95.00' });
    await assertLedgerConsistent(a.walletId, b.walletId);
  });
});
