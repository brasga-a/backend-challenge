// Revisão independente A: tempestade mista em 2 instâncias (BET/WIN/LOSS/REFUND/ROLLBACK, replays e reversões
// concorrentes da mesma referência) procurando lost update, reversão dupla ou ledger inconsistente.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { createWalletHttp, submitWagerRetrying, wagerBody } from '../support/http';

let apps: RunningApp[] = [];
const off = { OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false' };

beforeAll(async () => {
  apps = await Promise.all([startApp(off), startApp(off)]);
}, 40_000);
afterAll(async () => {
  await Promise.all(apps.map((a) => a.stop()));
});

describe('revisão A — tempestade mista', () => {
  test('3 wallets × 40 BETs com WIN/LOSS e 3 reversões concorrentes por BET', async () => {
    const wallets = await Promise.all([0, 1, 2].map(() => createWalletHttp(apps[0]!.baseUrl, '500.00')));
    const pick = (i: number) => apps[i % apps.length]!.baseUrl;
    const bets = wallets.flatMap((w) => Array.from({ length: 40 }, (_, i) => ({ w, ext: `bet-${newId()}`, i })));

    // fase 1: BETs (algumas com replay concorrente da mesma key)
    await Promise.all(
      bets.flatMap((b) => {
        const body = wagerBody(b.w, { externalTransactionId: b.ext, roundId: `r-${b.ext}`, money: { amount: '7.31', currency: 'BRL' } });
        const key = `k-${b.ext}`;
        return b.i % 4 === 0 ? [submitWagerRetrying(pick(b.i), body, key), submitWagerRetrying(pick(b.i + 1), body, key)] : [submitWagerRetrying(pick(b.i), body, key)];
      }),
    );
    // fase 2: por BET, um WIN ou LOSS + REFUND e ROLLBACK concorrentes, e às vezes um ROLLBACK de REFUND que ainda não existe
    await Promise.all(
      bets.flatMap((b) => {
        const ctx = { roundId: `r-${b.ext}`, referenceExternalTransactionId: b.ext };
        const ops = [
          wagerBody(b.w, { ...ctx, kind: b.i % 2 === 0 ? 'WIN' : 'LOSS', money: { amount: b.i % 2 === 0 ? '3.33' : '0.00', currency: 'BRL' } }),
          wagerBody(b.w, { ...ctx, kind: 'REFUND', externalTransactionId: `refund-${b.ext}`, money: { amount: '7.31', currency: 'BRL' } }),
          wagerBody(b.w, { ...ctx, kind: 'ROLLBACK', money: { amount: '7.31', currency: 'BRL' } }),
          wagerBody(b.w, { roundId: ctx.roundId, kind: 'ROLLBACK', referenceExternalTransactionId: `refund-${b.ext}`, money: { amount: '7.31', currency: 'BRL' } }),
        ];
        return ops.map((body, j) => submitWagerRetrying(pick(b.i + j), body));
      }),
    );

    const sql = testDb();
    const ids = wallets.map((w) => w.walletId);
    const [dup] = (await sql`
      select count(*)::int as n from (
        select reference_transaction_id from wager_transactions
         where wallet_id in ${sql(ids)} and status = 'PROCESSED' and kind in ('REFUND','ROLLBACK')
         group by reference_transaction_id having count(*) > 1) d`) as { n: number }[];
    const statuses = (await sql`
      select kind::text as kind, status::text as status, coalesce(failure_code,'') as fc, count(*)::int as n
        from wager_transactions where wallet_id in ${sql(ids)} group by 1,2,3 order by 1,2,3`) as Record<string, unknown>[];
    console.log('[review-a] tempestade:', JSON.stringify(statuses));
    expect(dup?.n).toBe(0);
    await assertLedgerConsistent(...ids);
  }, 120_000);
});
