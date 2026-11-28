import { afterAll, describe, expect, test } from 'bun:test';
import { SystemClock, UuidV7Generator } from '../../src/infrastructure/system';
import { ProcessWagerTransactionUseCase, type WagerRequest } from '../../src/modules/wagering/application/process-wager-transaction.use-case';
import { ResolvePendingReferenceUseCase } from '../../src/modules/wagering/application/resolve-pending-reference.use-case';
import { ReferenceRetryPolicy } from '../../src/modules/wagering/domain/reference-retry-policy';
import { WagerTransactionKind, WagerTransactionStatus } from '../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../src/shared/money';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { balanceOf, ledgerCount } from '../support/messaging';
import { testOrm } from '../support/orm';

// ADR-009 R1 (lease vencido) e § Ordem entre pendentes (plano do G4, D5), chamando a aplicação direto:
// os "dois workers" são duas chamadas de claim/resolve no mesmo processo, com o banco real.
const { orm, runner } = await testOrm();
afterAll(() => orm.close(true));

const ids = new UuidV7Generator();
const clock = new SystemClock();
const policy = ReferenceRetryPolicy.of({ baseDelayMs: 1, maxDelayMs: 10, maxAttempts: 1_000, ttlMs: 3_600_000 });
const createWallet = new CreateWalletUseCase(runner, ids, clock);
const process = new ProcessWagerTransactionUseCase(runner, ids, clock, policy);
const resolver = new ResolvePendingReferenceUseCase(runner, ids, clock, policy);
const sql = testDb();
const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });

async function openWallet() {
  const playerId = newId();
  const { wallet } = await createWallet.execute({ playerId, initialBalance: brl('100.00'), correlationId: 'c' });
  return { walletId: wallet.id, playerId };
}

function req(w: { walletId: string; playerId: string }, o: Partial<WagerRequest>): WagerRequest {
  return {
    providerId: 'provider-a',
    externalTransactionId: `ext-${newId()}`,
    playerId: w.playerId,
    walletId: w.walletId,
    roundId: 'round-1',
    gameId: 'g',
    kind: WagerTransactionKind.Bet,
    money: brl('25.00'),
    ...o,
  };
}
const send = (r: WagerRequest) => process.execute({ request: r, idempotencyKey: `k-${r.externalTransactionId}`, correlationId: 'c' });

/** Só as pendências deste teste ficam vencidas: as demais do banco são empurradas para o futuro durante o claim. */
async function claimOnly(txIds: string[]) {
  await sql`update wager_transactions set next_attempt_at = now() + interval '1 hour'
             where status = 'PENDING_REFERENCE' and not (id in ${sql(txIds)})`;
  await sql`update wager_transactions set next_attempt_at = now() - interval '1 second' where id in ${sql(txIds)}`;
  return resolver.claim(20, 30_000);
}

describe('PendingReferenceWorker: lease e ordem', () => {
  test('lease vencido: o worker A perde o claim para o B e pula; um único processamento', async () => {
    const w = await openWallet();
    const betExt = `bet-${newId()}`;
    const refund = await send(req(w, { kind: WagerTransactionKind.Refund, referenceExternalTransactionId: betExt }));
    expect(refund.transaction.status).toBe(WagerTransactionStatus.PendingReference);
    await send(req(w, { externalTransactionId: betExt }));

    const [claimA] = await claimOnly([refund.transaction.id]);
    expect(claimA?.id).toBe(refund.transaction.id);
    // A demora: o lease vence e B pega a mesma linha com um lease novo
    const [claimB] = await claimOnly([refund.transaction.id]);
    expect(claimB?.id).toBe(refund.transaction.id);
    expect(claimB?.lease.getTime()).not.toBe(claimA?.lease.getTime());

    if (!claimA || !claimB) throw new Error('claims ausentes');
    expect(await resolver.resolve(claimA)).toMatchObject({ type: 'SKIPPED', reason: 'LEASE_LOST' });
    expect(await resolver.resolve(claimB)).toMatchObject({ type: 'RESOLVED', status: WagerTransactionStatus.Processed });
    // A tenta de novo depois: já não está pendente
    expect(await resolver.resolve(claimA)).toMatchObject({ type: 'SKIPPED', reason: 'NOT_PENDING' });

    expect(await balanceOf(w.walletId)).toBe('100.00');
    expect(await ledgerCount(w.walletId)).toBe(3); // OPENING, BET, REFUND
    await assertLedgerConsistent(w.walletId);
  });

  test('duas reversões pendentes da mesma BET: a mais antiga vence, mesmo que a nova seja pega primeiro (D5)', async () => {
    const w = await openWallet();
    const betExt = `bet-${newId()}`;
    const older = await send(req(w, { kind: WagerTransactionKind.Refund, referenceExternalTransactionId: betExt }));
    const newer = await send(req(w, { kind: WagerTransactionKind.Rollback, referenceExternalTransactionId: betExt }));
    await send(req(w, { externalTransactionId: betExt }));

    const claims = await claimOnly([newer.transaction.id]);
    expect(claims.map((c) => c.id)).toEqual([newer.transaction.id]);
    const [claim] = claims;
    if (!claim) throw new Error('claim ausente');
    expect(await resolver.resolve(claim)).toMatchObject({ type: 'RESOLVED', siblings: 1 });

    const rows = (await sql`select id, status::text as status, failure_code from wager_transactions where id in ${sql([
      older.transaction.id,
      newer.transaction.id,
    ])}`) as { id: string; status: string; failure_code: string | null }[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(older.transaction.id)).toMatchObject({ status: 'PROCESSED', failure_code: null });
    expect(byId.get(newer.transaction.id)).toMatchObject({ status: 'REJECTED', failure_code: 'ALREADY_REVERSED' });
    expect(await balanceOf(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  });
});
