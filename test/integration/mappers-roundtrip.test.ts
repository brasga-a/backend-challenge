import { afterAll, describe, expect, test } from 'bun:test';
import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../../src/database/mikro-orm.config';
import { Money } from '../../src/shared/money';
import { Wallet } from '../../src/modules/wallet/domain/wallet';
import { WalletMapper, LedgerEntryMapper } from '../../src/modules/wallet/infrastructure/wallet.mapper';
import { LedgerEntrySchema, WalletSchema } from '../../src/modules/wallet/infrastructure/wallet.rows';
import { WagerTransaction } from '../../src/modules/wagering/domain/wager-transaction';
import { WagerTransactionMapper } from '../../src/modules/wagering/infrastructure/wager-transaction.mapper';
import { WagerTransactionSchema } from '../../src/modules/wagering/infrastructure/wager-transaction.rows';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId } from '../support/db';
import { requireEnv } from '../support/test-env';

// Ida e volta pelo PostgreSQL real (roadmap G3.1): o maior valor de entrada sai idêntico, como string.
const orm = await MikroORM.init(createOrmConfig(requireEnv('DATABASE_URL')));
afterAll(() => orm.close(true));

describe('mappers com PostgreSQL real', () => {
  test('wallet, OPENING e lançamento com 9999999999999999.99', async () => {
    const initial = Money.from({ amount: '9999999999999999.99', currency: 'BRL' });
    const now = new Date();
    const { wallet, openingEntry } = Wallet.open({
      id: newId(),
      playerId: newId(),
      initialBalance: initial,
      now,
      opening: { transactionId: newId(), ledgerEntryId: newId() },
    });
    if (!openingEntry) throw new Error('sem lançamento de abertura');
    const opening = WagerTransaction.createOpening({
      id: openingEntry.transactionId,
      walletId: wallet.id,
      playerId: wallet.playerId,
      money: initial,
      payloadHash: 'a'.repeat(64),
      createdAt: now,
    });
    opening.markProcessed(undefined, now, wallet.balance);

    await orm.em.fork().transactional(async (em) => {
      await em.insert(WalletSchema, WalletMapper.toRow(wallet));
      await em.insert(WagerTransactionSchema, WagerTransactionMapper.toRow(opening));
      await em.insert(LedgerEntrySchema, LedgerEntryMapper.toRow(openingEntry));
    });

    const em = orm.em.fork();
    const walletRow = await em.findOneOrFail(WalletSchema, { id: wallet.id });
    expect(walletRow.balanceAmount).toBe('9999999999999999.99');
    expect(WalletMapper.toDomain(walletRow).balance.equals(initial)).toBe(true);

    const txRow = await em.findOneOrFail(WagerTransactionSchema, { id: opening.id });
    const tx = WagerTransactionMapper.toDomain(txRow);
    expect(tx.resultBalance?.toString()).toBe('9999999999999999.99');
    expect(tx.resultBalance?.currency).toBe('BRL');

    const entryRow = await em.findOneOrFail(LedgerEntrySchema, { transactionId: opening.id });
    expect(LedgerEntryMapper.toDomain(entryRow).balanceAfter.toString()).toBe('9999999999999999.99');

    await assertLedgerConsistent(wallet.id);
  });

  test('numeric(20,2) no limite de 18 dígitos inteiros volta como string exata', async () => {
    const [row] = await orm.em
      .fork()
      .getConnection()
      .execute<Array<{ v: unknown }>>(`select 999999999999999999.99::numeric(20,2) as v`);
    expect(row?.v).toBe('999999999999999999.99');
    expect(Money.fromStored(row?.v as string, 'BRL').toString()).toBe('999999999999999999.99');
  });
});
