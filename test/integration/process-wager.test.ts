import { afterAll, describe, expect, test } from 'bun:test';
import {
  DatabaseError,
  IdempotencyConflictError,
  InvariantViolationError,
  WalletNotFoundError,
} from '../../src/application/errors';
import type { Repositories, TransactionRunner } from '../../src/application/ports';
import { SystemClock, UuidV7Generator } from '../../src/infrastructure/system';
import {
  ProcessWagerTransactionUseCase,
  type WagerRequest,
} from '../../src/modules/wagering/application/process-wager-transaction.use-case';
import { toHttpResult } from '../../src/modules/wagering/application/wager-result';
import { FailureCode } from '../../src/modules/wagering/domain/failure-code';
import { WagerTransactionKind, WagerTransactionStatus } from '../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../src/shared/money';
import type { IdGenerator } from '../../src/shared/ports';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { testOrm } from '../support/orm';

const { orm, runner } = await testOrm();
afterAll(() => orm.close(true));

const ids = new UuidV7Generator();
const clock = new SystemClock();
const createWallet = new CreateWalletUseCase(runner, ids, clock);
const useCase = new ProcessWagerTransactionUseCase(runner, ids, clock);
const sql = testDb();
const money = (amount: string, currency = 'BRL') => Money.from({ amount, currency });

interface Ctx {
  walletId: string;
  playerId: string;
}

async function openWallet(amount = '1000.00', currency = 'BRL'): Promise<Ctx> {
  const playerId = newId();
  const { wallet } = await createWallet.execute({ playerId, initialBalance: money(amount, currency), correlationId: 'c-open' });
  return { walletId: wallet.id, playerId };
}

function request(ctx: Ctx, o: Partial<WagerRequest> & { amount?: string; currency?: string } = {}): WagerRequest {
  const { amount, currency, ...rest } = o;
  return {
    providerId: 'provider-a',
    externalTransactionId: `ext-${newId()}`,
    playerId: ctx.playerId,
    walletId: ctx.walletId,
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind: WagerTransactionKind.Bet,
    money: money(amount ?? '25.00', currency ?? 'BRL'),
    ...rest,
  };
}

const send = (req: WagerRequest, key = `${req.providerId}:${req.externalTransactionId}`, uc = useCase) =>
  uc.execute({ request: req, idempotencyKey: key, correlationId: `corr-${req.externalTransactionId}` });

function one<T>(rows: unknown): T {
  const [row] = rows as T[];
  if (row === undefined) throw new Error('consulta sem linha');
  return row;
}

async function balanceOf(walletId: string): Promise<string> {
  const [row] = await sql`select balance_amount::text as amount from wallets where id = ${walletId}`;
  return (row as { amount: string }).amount;
}
async function eventsOf(aggregateId: string): Promise<string[]> {
  const rows = await sql`select event_type from outbox_messages where aggregate_id = ${aggregateId} order by event_type`;
  return (rows as { event_type: string }[]).map((r) => r.event_type);
}
async function ledgerCountOf(transactionId: string): Promise<number> {
  const [row] = await sql`select count(*)::int as n from wallet_ledger_entries where transaction_id = ${transactionId}`;
  return (row as { n: number }).n;
}

/** Runner real com uma falha injetada na primeira chamada de `financial` (o PostgreSQL continua real). */
function failingOnce(error: () => unknown): TransactionRunner {
  let pending = true;
  return {
    financial: <T>(work: (repos: Repositories) => Promise<T>) =>
      runner.financial(async (repos) => {
        const result = await work(repos);
        if (pending) {
          pending = false;
          throw error();
        }
        return result;
      }),
    transaction: (work) => runner.transaction(work),
    read: (work) => runner.read(work),
  };
}

describe('ProcessWagerTransactionUseCase (design/01)', () => {
  test('BET → WIN → LOSS: lançamentos e eventos esperados; LOSS sem lançamento nem WalletBalanceChanged', async () => {
    const ctx = await openWallet('100.00');
    const bet = await send(request(ctx, { amount: '30.00' }));
    expect(bet.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(bet.transaction.resultBalance?.toJSON()).toEqual({ amount: '70.00', currency: 'BRL' });
    expect(toHttpResult(bet).status).toBe(201);
    expect(await ledgerCountOf(bet.transaction.id)).toBe(1);
    expect(await eventsOf(bet.transaction.id)).toEqual(['WagerTransactionProcessed']);
    expect(await eventsOf(ctx.walletId)).toEqual(['WalletBalanceChanged', 'WalletBalanceChanged']); // OPENING + BET

    const win = await send(
      request(ctx, { kind: WagerTransactionKind.Win, amount: '50.00', referenceExternalTransactionId: bet.transaction.externalTransactionId }),
    );
    expect(win.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(win.transaction.referenceTransactionId).toBe(bet.transaction.id);
    expect(await balanceOf(ctx.walletId)).toBe('120.00');

    const loss = await send(request(ctx, { kind: WagerTransactionKind.Loss, amount: '30.00', roundId: 'round-2' }));
    expect(loss.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(loss.transaction.resultBalance?.toJSON()).toEqual({ amount: '120.00', currency: 'BRL' });
    expect(await ledgerCountOf(loss.transaction.id)).toBe(0);
    expect(await eventsOf(loss.transaction.id)).toEqual(['WagerTransactionProcessed']);
    expect(await eventsOf(ctx.walletId)).toHaveLength(3); // LOSS não gera WalletBalanceChanged

    const { version } = one<{ version: number }>(await sql`select version from wallets where id = ${ctx.walletId}`);
    expect(version).toBe(3);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('REFUND e ROLLBACK devolvem o valor; segunda reversão da mesma BET → ALREADY_REVERSED (ADR-007)', async () => {
    const ctx = await openWallet('100.00');
    const bet1 = await send(request(ctx, { amount: '40.00' }));
    const refund = await send(
      request(ctx, { kind: WagerTransactionKind.Refund, amount: '40.00', referenceExternalTransactionId: bet1.transaction.externalTransactionId }),
    );
    expect(refund.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(await balanceOf(ctx.walletId)).toBe('100.00');

    const second = await send(
      request(ctx, { kind: WagerTransactionKind.Rollback, amount: '40.00', referenceExternalTransactionId: bet1.transaction.externalTransactionId }),
    );
    expect(second.transaction.status).toBe(WagerTransactionStatus.Rejected);
    expect(second.transaction.failureCode).toBe(FailureCode.AlreadyReversed);
    expect(toHttpResult(second).status).toBe(422);
    expect(await ledgerCountOf(second.transaction.id)).toBe(0);
    expect(await eventsOf(second.transaction.id)).toEqual(['WagerTransactionRejected']);

    const bet2 = await send(request(ctx, { amount: '10.00', roundId: 'round-2' }));
    const rollback = await send(
      request(ctx, {
        kind: WagerTransactionKind.Rollback,
        amount: '10.00',
        roundId: 'round-2',
        referenceExternalTransactionId: bet2.transaction.externalTransactionId,
      }),
    );
    expect(rollback.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(await balanceOf(ctx.walletId)).toBe('100.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('REFUND sem referência existente → PENDING_REFERENCE (202), sem lançamento', async () => {
    const ctx = await openWallet('10.00');
    const req = request(ctx, { kind: WagerTransactionKind.Refund, amount: '5.00', referenceExternalTransactionId: 'ainda-nao-chegou' });
    const r = await send(req);
    expect(r.transaction.status).toBe(WagerTransactionStatus.PendingReference);
    expect(toHttpResult(r).status).toBe(202);
    expect(await ledgerCountOf(r.transaction.id)).toBe(0);
    expect(await eventsOf(r.transaction.id)).toEqual(['WagerTransactionPendingReference']);
    const replay = await send(req);
    expect(replay.idempotentReplay).toBe(true);
    expect(toHttpResult(replay).status).toBe(202);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('replay devolve o saldo persistido da época, não o atual', async () => {
    const ctx = await openWallet('100.00');
    const req = request(ctx, { amount: '10.00' });
    const first = await send(req);
    await send(request(ctx, { amount: '20.00' }));
    const replay = await send(req);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.transaction.id).toBe(first.transaction.id);
    expect(replay.transaction.resultBalance?.toJSON()).toEqual({ amount: '90.00', currency: 'BRL' });
    expect(toHttpResult(replay).status).toBe(200);
    expect(await balanceOf(ctx.walletId)).toBe('70.00');
    expect(await ledgerCountOf(first.transaction.id)).toBe(1); // replay não lança de novo
    await assertLedgerConsistent(ctx.walletId);
  });

  test('CURRENCY_MISMATCH (USD numa wallet BRL): REJECTED com saldo em BRL, inclusive no replay (INV-I03)', async () => {
    const ctx = await openWallet('50.00');
    const req = request(ctx, { amount: '5.00', currency: 'USD' });
    const first = await send(req);
    expect(first.transaction.failureCode).toBe(FailureCode.CurrencyMismatch);
    const replay = await send(req);
    expect(replay.idempotentReplay).toBe(true);
    for (const r of [first, replay]) {
      const http = toHttpResult(r);
      expect(http.status).toBe(422);
      if (http.kind === 'result') expect(http.body.balance).toEqual({ amount: '50.00', currency: 'BRL' });
    }
    expect(await eventsOf(first.transaction.id)).toEqual(['WagerTransactionRejected']);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('INSUFFICIENT_FUNDS: REJECTED, saldo intacto, sem lançamento', async () => {
    const ctx = await openWallet('5.00');
    const r = await send(request(ctx, { amount: '5.01' }));
    expect(r.transaction.failureCode).toBe(FailureCode.InsufficientFunds);
    expect(await balanceOf(ctx.walletId)).toBe('5.00');
    expect(await ledgerCountOf(r.transaction.id)).toBe(0);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('conflitos da ADR-004: mesma key com payload diferente; mesmo externalId com outra key → 409, nada persiste', async () => {
    const ctx = await openWallet('100.00');
    const req = request(ctx, { amount: '10.00' });
    const key1 = `key-${newId()}`;
    await send(req, key1);
    expect(await send({ ...req, money: money('11.00') }, key1).catch((e: unknown) => e)).toBeInstanceOf(IdempotencyConflictError);
    expect(await send(req, `key-${newId()}`).catch((e: unknown) => e)).toBeInstanceOf(IdempotencyConflictError);
    const { n } = one<{ n: number }>(
      await sql`select count(*)::int as n from wager_transactions where wallet_id = ${ctx.walletId} and kind = 'BET'`,
    );
    expect(n).toBe(1);
    expect(await balanceOf(ctx.walletId)).toBe('90.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('WALLET_NOT_FOUND não persiste nem reserva a key: criada a wallet, o mesmo pedido é aplicado', async () => {
    const walletId = newId();
    const playerId = newId();
    const req = request({ walletId, playerId }, { amount: '10.00' });
    expect(await send(req).catch((e: unknown) => e)).toBeInstanceOf(WalletNotFoundError);
    const { n } = one<{ n: number }>(await sql`select count(*)::int as n from wager_transactions where wallet_id = ${walletId}`);
    expect(n).toBe(0);

    const fixedFirst: IdGenerator = {
      first: true,
      next() {
        if (this.first) {
          this.first = false;
          return walletId;
        }
        return ids.next();
      },
    } as IdGenerator & { first: boolean };
    await new CreateWalletUseCase(runner, fixedFirst, clock).execute({ playerId, initialBalance: money('100.00'), correlationId: 'c' });
    const applied = await send(req);
    expect(applied.idempotentReplay).toBe(false);
    expect(applied.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(await balanceOf(walletId)).toBe('90.00');
    await assertLedgerConsistent(walletId);
  });

  test('23505 em uq_tx_provider_key reexecuta uma vez em fork novo e aplica uma única vez', async () => {
    const ctx = await openWallet('100.00');
    const uc = new ProcessWagerTransactionUseCase(
      failingOnce(() => new DatabaseError('23505', 'uq_tx_provider_key', new Error('injetado'))),
      ids,
      clock,
    );
    const r = await send(request(ctx, { amount: '10.00' }), undefined, uc);
    expect(r.transaction.status).toBe(WagerTransactionStatus.Processed);
    expect(r.idempotentReplay).toBe(false);
    expect(await balanceOf(ctx.walletId)).toBe('90.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('invariante (23514) → rollback + FAILED numa transação nova, sem lançamento e sem evento; replay → FAILED (500)', async () => {
    const ctx = await openWallet('100.00');
    const uc = new ProcessWagerTransactionUseCase(
      failingOnce(() => new DatabaseError('23514', 'ck_qualquer', new Error('injetado'))),
      ids,
      clock,
    );
    const req = request(ctx, { amount: '10.00' });
    const r = await send(req, undefined, uc);
    expect(r.transaction.status).toBe(WagerTransactionStatus.Failed);
    expect(toHttpResult(r)).toMatchObject({ kind: 'failed', status: 500, transactionId: r.transaction.id });
    expect(await balanceOf(ctx.walletId)).toBe('100.00');
    expect(await ledgerCountOf(r.transaction.id)).toBe(0);
    expect(await eventsOf(r.transaction.id)).toEqual([]);

    const [row] = (await sql`select status, failure_code from wager_transactions where id = ${r.transaction.id}`) as {
      status: string;
      failure_code: string;
    }[];
    expect(row).toEqual({ status: 'FAILED', failure_code: 'INTERNAL_INVARIANT_VIOLATION' });

    const replay = await send(req);
    expect(replay.idempotentReplay).toBe(true);
    expect(toHttpResult(replay).status).toBe(500);
    await assertLedgerConsistent(ctx.walletId);
  });

  test('affectedRows ≠ 1 (InvariantViolationError) também vira FAILED', async () => {
    const ctx = await openWallet('100.00');
    const uc = new ProcessWagerTransactionUseCase(
      failingOnce(() => new InvariantViolationError('injetado')),
      ids,
      clock,
    );
    const r = await send(request(ctx, { amount: '1.00' }), undefined, uc);
    expect(r.transaction.status).toBe(WagerTransactionStatus.Failed);
    expect(await balanceOf(ctx.walletId)).toBe('100.00');
    await assertLedgerConsistent(ctx.walletId);
  });

  test('outbox: eventos da transação com aggregate_id = id da transação, payload com correlationId', async () => {
    const ctx = await openWallet('100.00');
    const req = request(ctx, { amount: '1.00' });
    const r = await send(req);
    const rows = (await sql`select event_type, payload, published_at from outbox_messages where aggregate_id = ${r.transaction.id}`) as {
      event_type: string;
      payload: { correlationId: string; data: { transactionId: string; balanceAfter: unknown } };
      published_at: Date | null;
    }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.published_at).toBeNull();
    expect(rows[0]?.payload.correlationId).toBe(`corr-${req.externalTransactionId}`);
    expect(rows[0]?.payload.data.transactionId).toBe(r.transaction.id);
    expect(rows[0]?.payload.data.balanceAfter).toEqual({ amount: '99.00', currency: 'BRL' });
    await assertLedgerConsistent(ctx.walletId);
  });
});
