import { afterAll, describe, expect, test } from 'bun:test';
import { NotFoundError, RequestValidationError, WalletAlreadyExistsError } from '../../src/application/errors';
import { SystemClock, UuidV7Generator } from '../../src/infrastructure/system';
import { WagerTransactionKind, WagerTransactionStatus } from '../../src/modules/wagering/domain/wager-transaction';
import { WagerTransaction } from '../../src/modules/wagering/domain/wager-transaction';
import { TransactionQueries } from '../../src/modules/wagering/application/transaction-queries';
import { computeWagerPayloadHash } from '../../src/modules/wagering/domain/wager-payload';
import { CreateWalletUseCase } from '../../src/modules/wallet/application/create-wallet.use-case';
import { LedgerDirection } from '../../src/modules/wallet/domain/ledger-entry';
import { WalletQueries } from '../../src/modules/wallet/application/wallet-queries';
import { Money } from '../../src/shared/money';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';
import { testOrm } from '../support/orm';

const { orm, runner } = await testOrm();
afterAll(() => orm.close(true));

const ids = new UuidV7Generator();
const createWallet = new CreateWalletUseCase(runner, ids, new SystemClock());
const wallets = new WalletQueries(runner);
const transactions = new TransactionQueries(runner);
const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });
const sql = testDb();

async function outboxOf(...aggregateIds: string[]) {
  return sql`select event_type, aggregate_id, payload from outbox_messages
             where aggregate_id in ${sql(aggregateIds)} and published_at is null order by event_type`;
}

/** Crédito WIN direto pelos repositórios, para ter um ledger com várias versões. */
async function seedWin(walletId: string, playerId: string, amount: string): Promise<void> {
  await runner.financial(async (repos) => {
    const wallet = await repos.wallets.lockById(walletId);
    if (!wallet) throw new Error('wallet sumiu');
    const expected = wallet.version;
    const money = brl(amount);
    const externalTransactionId = `seed-${newId()}`;
    const base = {
      providerId: 'provider-a',
      externalTransactionId,
      playerId,
      walletId,
      roundId: 'round-seed',
      gameId: 'game-seed',
      kind: WagerTransactionKind.Win,
      referenceExternalTransactionId: undefined,
    };
    const tx = WagerTransaction.create({
      ...base,
      id: newId(),
      idempotencyKey: externalTransactionId,
      payloadHash: computeWagerPayloadHash({ ...base, money: money.toJSON() }),
      money,
      createdAt: new Date(),
    });
    const entry = wallet.credit(money, { transactionId: tx.id, ledgerEntryId: newId(), at: new Date() });
    tx.markProcessed(undefined, new Date(), wallet.balance);
    await repos.transactions.insert(tx);
    await repos.ledger.insert(entry);
    await repos.wallets.updateBalance(wallet, expected);
  });
}

describe('CreateWalletUseCase (design/01)', () => {
  test('saldo inicial 100.00 → wallet v1, tx OPENING PROCESSED, 1 lançamento CREDIT v1, 2 eventos na outbox', async () => {
    const playerId = newId();
    const { wallet, openingTransaction } = await createWallet.execute({
      playerId,
      initialBalance: brl('100.00'),
      correlationId: 'corr-open-100',
    });
    expect(wallet.version).toBe(1);
    expect(wallet.balance.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });
    if (!openingTransaction) throw new Error('esperava transação OPENING');

    const stored = await wallets.getWallet(wallet.id);
    expect(stored.playerId).toBe(playerId);
    expect(stored.balance.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });
    expect(stored.version).toBe(1);

    const tx = await transactions.getById(openingTransaction.id);
    expect(tx.kind).toBe(WagerTransactionKind.Opening);
    expect(tx.status).toBe(WagerTransactionStatus.Processed);
    expect(tx.providerId).toBe('internal');
    expect(tx.externalTransactionId).toBe(`opening:${wallet.id}`);
    expect(tx.idempotencyKey).toBe(`opening:${wallet.id}`);
    expect(tx.resultBalance?.toJSON()).toEqual({ amount: '100.00', currency: 'BRL' });
    expect((await transactions.getByExternal('internal', `opening:${wallet.id}`)).id).toBe(tx.id);

    const page = await wallets.listLedger(wallet.id);
    expect(page.nextCursor).toBeNull();
    expect(page.items).toHaveLength(1);
    const [entry] = page.items;
    expect(entry?.walletVersion).toBe(1);
    expect(entry?.direction).toBe(LedgerDirection.Credit);
    expect(entry?.transactionId).toBe(tx.id);
    expect(entry?.balanceBefore.toJSON()).toEqual({ amount: '0.00', currency: 'BRL' });

    const events = await outboxOf(wallet.id, tx.id);
    expect(events.map((e: { event_type: string }) => e.event_type)).toEqual(['WagerTransactionProcessed', 'WalletBalanceChanged']);
    for (const e of events as { payload: { correlationId: string; eventId: string } }[]) {
      expect(e.payload.correlationId).toBe('corr-open-100');
    }
    const changed = (events as { event_type: string; payload: { data: { walletVersion: number; balanceAfter: unknown } } }[]).find(
      (e) => e.event_type === 'WalletBalanceChanged',
    );
    expect(changed?.payload.data.walletVersion).toBe(1);
    expect(changed?.payload.data.balanceAfter).toEqual({ amount: '100.00', currency: 'BRL' });

    await assertLedgerConsistent(wallet.id);
  });

  test('saldo inicial 0.00 → só a wallet em v1: sem transação, sem lançamento, sem evento', async () => {
    const { wallet, openingTransaction } = await createWallet.execute({
      playerId: newId(),
      initialBalance: brl('0.00'),
      correlationId: 'corr-open-0',
    });
    expect(openingTransaction).toBeUndefined();
    expect((await wallets.getWallet(wallet.id)).version).toBe(1);
    expect((await wallets.listLedger(wallet.id)).items).toHaveLength(0);
    const [{ count }] = await sql`select count(*)::int as count from wager_transactions where wallet_id = ${wallet.id}`;
    expect(count).toBe(0);
    expect(await outboxOf(wallet.id)).toHaveLength(0);
    await assertLedgerConsistent(wallet.id);
  });

  test('mesmo player e moeda → WalletAlreadyExistsError (INV-F13) e nada da segunda tentativa persiste', async () => {
    const playerId = newId();
    const first = await createWallet.execute({ playerId, initialBalance: brl('10.00'), correlationId: 'c1' });
    const error = await createWallet
      .execute({ playerId, initialBalance: brl('50.00'), correlationId: 'c2' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WalletAlreadyExistsError);
    const rows = await sql`select id from wallets where player_id = ${playerId}`;
    expect(rows).toHaveLength(1);
    const [{ count }] = await sql`select count(*)::int as count from wager_transactions where player_id = ${playerId}`;
    expect(count).toBe(1);
    // outra moeda para o mesmo player é permitida
    const usd = await createWallet.execute({
      playerId,
      initialBalance: Money.from({ amount: '5.00', currency: 'USD' }),
      correlationId: 'c3',
    });
    await assertLedgerConsistent(first.wallet.id, usd.wallet.id);
  });

  test('ledger paginado: DESC, sem repetir nem pular, nextCursor null na última página', async () => {
    const playerId = newId();
    const { wallet } = await createWallet.execute({ playerId, initialBalance: brl('1.00'), correlationId: 'c-page' });
    for (let i = 0; i < 6; i++) await seedWin(wallet.id, playerId, '2.00');

    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await wallets.listLedger(wallet.id, { cursor, limit: 3 });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((e) => e.walletVersion));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor);
    expect(seen).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect(pages).toBe(3);

    // página exata: 7 itens com limit 7 → sem próxima página
    expect((await wallets.listLedger(wallet.id, { limit: 7 })).nextCursor).toBeNull();
    expect((await wallets.listLedger(wallet.id, { limit: 6 })).nextCursor).not.toBeNull();
    expect((await wallets.getWallet(wallet.id)).balance.toJSON()).toEqual({ amount: '13.00', currency: 'BRL' });
    await assertLedgerConsistent(wallet.id);
  });

  test('consultas: wallet/transação inexistente → NotFoundError; cursor inválido → RequestValidationError', async () => {
    const { wallet } = await createWallet.execute({ playerId: newId(), initialBalance: brl('0.00'), correlationId: 'c-q' });
    expect(await wallets.getWallet(newId()).catch((e: unknown) => e)).toBeInstanceOf(NotFoundError);
    expect(await wallets.listLedger(newId()).catch((e: unknown) => e)).toBeInstanceOf(NotFoundError);
    expect(await transactions.getById(newId()).catch((e: unknown) => e)).toBeInstanceOf(NotFoundError);
    expect(await transactions.getByExternal('provider-a', 'nao-existe').catch((e: unknown) => e)).toBeInstanceOf(NotFoundError);
    expect(await wallets.listLedger(wallet.id, { cursor: 'lixo!' }).catch((e: unknown) => e)).toBeInstanceOf(RequestValidationError);
    await assertLedgerConsistent(wallet.id);
  });
});
