import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { MikroORM } from '@mikro-orm/postgresql';
import { evaluateReconciliation } from '../../src/modules/wallet/application/reconcile-wallet';
import { readSnapshot } from '../../src/modules/wallet/infrastructure/reconciliation.reader';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { call, createWalletHttp, submitWager, wagerBody } from '../support/http';
import { metricDelta, readMetrics } from '../support/metrics';
import { testOrm } from '../support/orm';

// G6.3 (README §9; design/01 § ReconcileWalletUseCase): reconciliação sem correção silenciosa.
let app: RunningApp;
let orm: MikroORM;
beforeAll(async () => {
  app = await startApp({ CONSUMER_ENABLED: 'false', OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
  orm = (await testOrm()).orm;
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await orm?.close(true);
});

const brl = (amount: string) => ({ amount, currency: 'BRL' });
const reconcile = (walletId: string, as?: 'provider-a' | 'none') => call(app.baseUrl, 'POST', `/wallets/${walletId}/reconciliation`, undefined, {}, as);

describe('POST /wallets/:walletId/reconciliation', () => {
  test('wallet com 20 operações mistas → consistente, diferença 0.00, checkedEntries = nº de lançamentos', async () => {
    const w = await createWalletHttp(app.baseUrl, '1000.00');
    const ops = [
      ...Array.from({ length: 8 }, () => ({ kind: 'BET', money: brl('12.34') })),
      ...Array.from({ length: 6 }, () => ({ kind: 'WIN', money: brl('7.89') })),
      ...Array.from({ length: 4 }, () => ({ kind: 'LOSS', money: brl('0.00') })),
    ];
    for (const op of ops) expect([200, 201]).toContain((await submitWager(app.baseUrl, wagerBody(w, op))).status);
    const betExt = `ext-${newId()}`;
    expect((await submitWager(app.baseUrl, wagerBody(w, { externalTransactionId: betExt, money: brl('50.00') }))).status).toBe(201);
    expect((await submitWager(app.baseUrl, wagerBody(w, { kind: 'REFUND', money: brl('50.00'), referenceExternalTransactionId: betExt }))).status).toBe(201);

    const [{ n } = { n: -1 }] = (await testDb()`select count(*)::int as n from wallet_ledger_entries where wallet_id = ${w.walletId}`) as { n: number }[];
    const res = await reconcile(w.walletId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      walletId: w.walletId,
      difference: brl('0.00'),
      consistent: true,
      chainConsistent: true,
      checkedEntries: n,
    });
    expect(res.body['storedBalance']).toEqual(res.body['calculatedBalance']);
    expect(res.body['reason']).toBeUndefined();
    await assertLedgerConsistent(w.walletId);
  });

  test('wallet aberta com 0 (sem lançamentos) → consistente com 0.00 (ADR-003 R3)', async () => {
    const w = await createWalletHttp(app.baseUrl, '0.00');
    const res = await reconcile(w.walletId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ storedBalance: brl('0.00'), calculatedBalance: brl('0.00'), consistent: true, checkedEntries: 0 });
    await assertLedgerConsistent(w.walletId);
  });

  test('divergência forjada → 200 consistent:false, difference 1.00, métrica e log error; não corrige; fixture restaurada', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    expect((await submitWager(app.baseUrl, wagerBody(w))).status).toBe(201); // 75.00
    const sql = testDb();
    const before = await readMetrics(app.baseUrl);
    // forja só no saldo materializado: o ledger é append-only (trigger) e não é tocado
    await sql`update wallets set balance_amount = balance_amount + 1.00 where id = ${w.walletId}`;
    try {
      const res = await reconcile(w.walletId);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        storedBalance: brl('76.00'),
        calculatedBalance: brl('75.00'),
        difference: brl('1.00'),
        consistent: false,
        chainConsistent: true,
      });
      const after = await readMetrics(app.baseUrl);
      expect(metricDelta(before, after, 'reconciliation_mismatch_total')).toBe(1);
      const logged = app.events('reconciliation.mismatch').find((e) => e['walletId'] === w.walletId);
      expect(logged?.['level']).toBe('error');
      expect(JSON.stringify(logged)).not.toContain('76.00');
      // não corrigiu nada: o saldo continua o forjado
      const [row] = (await sql`select balance_amount::text as a from wallets where id = ${w.walletId}`) as { a: string }[];
      expect(row?.a).toBe('76.00');
    } finally {
      await sql`update wallets set balance_amount = balance_amount - 1.00 where id = ${w.walletId}`;
    }
    const restored = await reconcile(w.walletId);
    expect(restored.body['consistent']).toBe(true);
    await assertLedgerConsistent(w.walletId);
  });

  test('cadeia quebrada (lançamento com balance_before errado, em transação com rollback) → chainConsistent:false', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    expect((await submitWager(app.baseUrl, wagerBody(w))).status).toBe(201); // v1 OPENING 100, v2 BET → 75
    const rollback = new Error('rollback proposital');
    let evaluated: ReturnType<typeof evaluateReconciliation> | undefined;
    await orm.em
      .fork()
      .transactional(async (em) => {
        const txId = newId();
        await em.execute(
          `insert into wager_transactions (id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id,
             player_id, round_id, game_id, kind, amount, currency, status, processed_at)
           values (?, 'provider-a', ?, ?, ?, ?, ?, 'r', 'g', 'WIN', 5.00, 'BRL', 'PROCESSED', now())`,
          [txId, `ext-${txId}`, `key-${txId}`, 'a'.repeat(64), w.walletId, w.playerId],
        );
        // ck_ledger_arithmetic aceita (after = before + amount), mas before (70) ≠ after anterior (75)
        await em.execute(
          `insert into wallet_ledger_entries (id, wallet_id, transaction_id, wallet_version, direction, amount, currency,
             balance_before, balance_after)
           values (?, ?, ?, 3, 'CREDIT', 5.00, 'BRL', 70.00, 75.00)`,
          [newId(), w.walletId, txId],
        );
        const snapshot = await readSnapshot(em, w.walletId);
        if (snapshot === undefined) throw new Error('snapshot ausente');
        evaluated = evaluateReconciliation(snapshot);
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(evaluated?.chainConsistent).toBe(false);
    expect(evaluated?.consistent).toBe(false);
    expect(evaluated?.checkedEntries).toBe(3);
    // o rollback desfez tudo: a wallet real segue consistente
    expect((await reconcile(w.walletId)).body['consistent']).toBe(true);
    await assertLedgerConsistent(w.walletId);
  });

  test('404 para wallet inexistente, 400 para id inválido, 403 para provider, 401 sem token', async () => {
    expect((await reconcile(newId())).status).toBe(404);
    expect((await reconcile('nao-e-uuid')).status).toBe(400);
    const w = await createWalletHttp(app.baseUrl, '10.00');
    expect((await reconcile(w.walletId, 'provider-a')).status).toBe(403);
    expect((await reconcile(w.walletId, 'none')).status).toBe(401);
    await assertLedgerConsistent(w.walletId);
  });
});
