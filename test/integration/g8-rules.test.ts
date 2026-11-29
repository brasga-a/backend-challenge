// G8 F6/F7/F8: um resultado por BET (ADR-014), dono da wallet (ADR-006) e "a primeira reversão recebida vence"
// também no fluxo principal (ADR-009). O repro r7 da revisão B e o teste "ADR-009" da revisão A viraram estes.
import { afterAll, describe, expect, test } from 'bun:test';
import { WalletNotFoundError } from '../../src/application/errors';
import { SystemClock, UuidV7Generator } from '../../src/infrastructure/system';
import {
  ProcessWagerTransactionUseCase,
  type WagerRequest,
} from '../../src/modules/wagering/application/process-wager-transaction.use-case';
import { FailureCode } from '../../src/modules/wagering/domain/failure-code';
import { WagerTransactionKind as K, WagerTransactionStatus as S } from '../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../src/shared/money';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { testOrm } from '../support/orm';

const ids = new UuidV7Generator();
const clock = new SystemClock();
const a = await testOrm();
const b = await testOrm(); // "outra instância": outro pool e outro portão por wallet
afterAll(async () => {
  await a.orm.close(true);
  await b.orm.close(true);
});
const useCase = new ProcessWagerTransactionUseCase(a.runner, ids, clock);
const otherInstance = new ProcessWagerTransactionUseCase(b.runner, ids, clock);
const sql = testDb();

interface Ctx {
  walletId: string;
  playerId: string;
}

async function openWallet(amount = '100.00'): Promise<Ctx> {
  const playerId = newId();
  const { wallet } = await new CreateWalletUseCase(a.runner, ids, clock).execute({
    playerId,
    initialBalance: Money.from({ amount, currency: 'BRL' }),
    correlationId: 'g8',
  });
  return { walletId: wallet.id, playerId };
}

function req(ctx: Ctx, kind: K, amount: string, o: Partial<WagerRequest> = {}): WagerRequest {
  return {
    providerId: 'provider-a',
    externalTransactionId: `g8-${newId()}`,
    playerId: ctx.playerId,
    walletId: ctx.walletId,
    roundId: 'round-g8',
    gameId: 'game-g8',
    kind,
    money: Money.from({ amount, currency: 'BRL' }),
    ...o,
  };
}

const send = (r: WagerRequest, uc = useCase) =>
  uc.execute({ request: r, idempotencyKey: `${r.providerId}:${r.externalTransactionId}`, correlationId: 'g8' });

async function balance(walletId: string): Promise<string> {
  const [row] = await sql`select balance_amount::text as b from wallets where id = ${walletId}`;
  return (row as { b: string }).b;
}

describe('ADR-014: um resultado por BET (revisão B M2, conformidade D-02)', () => {
  test.each([
    ['BET → REFUND → WIN', K.Refund, '10.00', FailureCode.AlreadyReversed, '100.00'],
    ['BET → LOSS → WIN', K.Loss, '0.00', FailureCode.ReferenceAlreadySettled, '90.00'],
    ['BET → WIN → WIN', K.Win, '50.00', FailureCode.ReferenceAlreadySettled, '140.00'],
  ])('%s: o último WIN é rejeitado e o saldo não muda', async (_label, middle, middleAmount, code, expected) => {
    const ctx = await openWallet();
    const bet = req(ctx, K.Bet, '10.00');
    expect((await send(bet)).transaction.status).toBe(S.Processed);
    const second = await send(req(ctx, middle, middleAmount, { referenceExternalTransactionId: bet.externalTransactionId }));
    expect(second.transaction.status).toBe(S.Processed);
    const win = await send(req(ctx, K.Win, '50.00', { referenceExternalTransactionId: bet.externalTransactionId }));
    expect(win.transaction.status).toBe(S.Rejected);
    expect(win.transaction.failureCode).toBe(code);
    expect(await balance(ctx.walletId)).toBe(expected);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('10 WINs da mesma BET em paralelo, em duas instâncias: um só é aplicado', async () => {
    const ctx = await openWallet();
    const bet = req(ctx, K.Bet, '10.00');
    await send(bet);
    const wins = Array.from({ length: 10 }, (_, i) =>
      send(req(ctx, K.Win, '50.00', { referenceExternalTransactionId: bet.externalTransactionId }), i % 2 === 0 ? useCase : otherInstance),
    );
    const results = await Promise.allSettled(wins);
    const statuses = results.map((r) => (r.status === 'fulfilled' ? r.value.transaction.status : 'ERRO'));
    expect(statuses.filter((s) => s === S.Processed)).toHaveLength(1);
    expect(await balance(ctx.walletId)).toBe('140.00');
    await assertLedgerConsistent(ctx.walletId);
  });
});

describe('ADR-007 R1: BET com resultado não volta por REFUND/ROLLBACK (decisão do arquiteto no G8)', () => {
  test.each([
    ['BET → WIN → REFUND', K.Win, '50.00', K.Refund, '140.00'],
    ['BET → WIN → ROLLBACK(BET)', K.Win, '50.00', K.Rollback, '140.00'],
    ['BET → LOSS → REFUND', K.Loss, '0.00', K.Refund, '90.00'],
  ])('%s: a reversão é rejeitada com REFERENCE_ALREADY_SETTLED e o saldo não muda', async (_l, result, amount, reversal, expected) => {
    const ctx = await openWallet();
    const bet = req(ctx, K.Bet, '10.00');
    await send(bet);
    expect((await send(req(ctx, result, amount, { referenceExternalTransactionId: bet.externalTransactionId }))).transaction.status).toBe(
      S.Processed,
    );
    const rev = await send(req(ctx, reversal, '10.00', { referenceExternalTransactionId: bet.externalTransactionId }));
    expect(rev.transaction.status).toBe(S.Rejected);
    expect(rev.transaction.failureCode).toBe(FailureCode.ReferenceAlreadySettled);
    expect(await balance(ctx.walletId)).toBe(expected);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('BET → WIN → ROLLBACK(WIN) → REFUND: com o WIN desfeito, o REFUND é aceito', async () => {
    const ctx = await openWallet();
    const bet = req(ctx, K.Bet, '10.00');
    await send(bet);
    const win = req(ctx, K.Win, '50.00', { referenceExternalTransactionId: bet.externalTransactionId });
    await send(win);
    const undo = await send(req(ctx, K.Rollback, '50.00', { referenceExternalTransactionId: win.externalTransactionId }));
    expect(undo.transaction.status).toBe(S.Processed);
    const refund = await send(req(ctx, K.Refund, '10.00', { referenceExternalTransactionId: bet.externalTransactionId }));
    expect(refund.transaction.status).toBe(S.Processed);
    expect(await balance(ctx.walletId)).toBe('100.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('WIN e REFUND da mesma BET em paralelo, em duas instâncias: só um é aplicado', async () => {
    const ctx = await openWallet();
    const bet = req(ctx, K.Bet, '10.00');
    await send(bet);
    const ref = { referenceExternalTransactionId: bet.externalTransactionId };
    const results = await Promise.all([
      send(req(ctx, K.Win, '50.00', ref), useCase),
      send(req(ctx, K.Refund, '10.00', ref), otherInstance),
    ]);
    const processed = results.filter((r) => r.transaction.status === S.Processed);
    expect(processed).toHaveLength(1);
    expect(await balance(ctx.walletId)).toBe(processed[0]?.transaction.kind === K.Win ? '140.00' : '100.00');
    await assertLedgerConsistent(ctx.walletId);
  });
});

describe('ADR-006: dono da wallet = 1º provider que operar (revisão A M6)', () => {
  test('provider-b numa wallet do provider-a → WALLET_NOT_FOUND, nada gravado, saldo intacto', async () => {
    const ctx = await openWallet();
    await send(req(ctx, K.Bet, '10.00'));
    const [owner] = await sql`select owner_provider_id from wallets where id = ${ctx.walletId}`;
    expect((owner as { owner_provider_id: string }).owner_provider_id).toBe('provider-a');

    const foreign = req(ctx, K.Bet, '10.00', { providerId: 'provider-b' });
    const error = await send(foreign).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WalletNotFoundError);
    const rows = await sql`select 1 from wager_transactions where provider_id = 'provider-b' and wallet_id = ${ctx.walletId}`;
    expect(rows).toHaveLength(0);
    expect(await balance(ctx.walletId)).toBe('90.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('wallet nova: quem operar primeiro vira dono, mesmo com a 1ª operação rejeitada', async () => {
    const ctx = await openWallet('5.00');
    const rejected = await send(req(ctx, K.Bet, '10.00', { providerId: 'provider-b' }));
    expect(rejected.transaction.failureCode).toBe(FailureCode.InsufficientFunds);
    const [owner] = await sql`select owner_provider_id from wallets where id = ${ctx.walletId}`;
    expect((owner as { owner_provider_id: string }).owner_provider_id).toBe('provider-b');
    await expect(send(req(ctx, K.Bet, '1.00'))).rejects.toBeInstanceOf(WalletNotFoundError);
    await assertLedgerConsistent(ctx.walletId);
  });
});

describe('ADR-009 no fluxo principal: a primeira reversão recebida vence (revisão A M2)', () => {
  test('REFUND pendente → BET → ROLLBACK: o REFUND é aplicado e o ROLLBACK vira ALREADY_REVERSED', async () => {
    const ctx = await openWallet();
    const betExt = `g8-bet-${newId()}`;
    const refund = await send(req(ctx, K.Refund, '10.00', { referenceExternalTransactionId: betExt }));
    expect(refund.transaction.status).toBe(S.PendingReference);
    await send(req(ctx, K.Bet, '10.00', { externalTransactionId: betExt }));
    const rollback = await send(req(ctx, K.Rollback, '10.00', { referenceExternalTransactionId: betExt }));
    expect(rollback.transaction.status).toBe(S.Rejected);
    expect(rollback.transaction.failureCode).toBe(FailureCode.AlreadyReversed);
    const [row] = await sql`select status from wager_transactions where id = ${refund.transaction.id}`;
    expect((row as { status: string }).status).toBe('PROCESSED');
    expect(await balance(ctx.walletId)).toBe('100.00');
    await assertLedgerConsistent(ctx.walletId);
  });
});
