import { afterAll, describe, expect, test } from 'bun:test';
import { InvariantViolationError, LockTimeoutError } from '../../src/application/errors';
import { Money } from '../../src/shared/money';
import { Wallet } from '../../src/modules/wallet/domain/wallet';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newDbConnection, newId } from '../support/db';
import { testOrm } from '../support/orm';

const { orm, runner } = await testOrm();
afterAll(() => orm.close(true));

async function createEmptyWallet(): Promise<Wallet> {
  const { wallet } = Wallet.open({
    id: newId(),
    playerId: newId(),
    initialBalance: Money.zero('BRL'),
    now: new Date(),
  });
  await runner.transaction((repos) => repos.wallets.insert(wallet));
  return wallet;
}

describe('WalletRepository', () => {
  test('updateBalance com versão desatualizada → InvariantViolationError (ADR-002 R3)', async () => {
    const wallet = await createEmptyWallet();
    const error = await runner
      .financial(async (repos) => {
        const locked = await repos.wallets.lockById(wallet.id);
        if (!locked) throw new Error('wallet sumiu');
        locked.credit(Money.from({ amount: '1.00', currency: 'BRL' }), { transactionId: newId(), ledgerEntryId: newId(), at: new Date() });
        await repos.wallets.updateBalance(locked, 7); // versão errada de propósito
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvariantViolationError);
    await assertLedgerConsistent(wallet.id); // rollback: nada mudou
  });

  test('lock: com a wallet A presa noutra conexão, A espera o lock_timeout e B conclui na hora (ADR-001)', async () => {
    const a = await createEmptyWallet();
    const b = await createEmptyWallet();
    const holder = newDbConnection();
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = holder.begin(async (tx) => {
      await tx`select id from wallets where id = ${a.id} for update`;
      locked();
      await released;
    });
    await isLocked;
    try {
      const startedB = performance.now();
      const walletB = await runner.financial((repos) => repos.wallets.lockById(b.id));
      expect(walletB?.id).toBe(b.id);
      expect(performance.now() - startedB).toBeLessThan(1_000);

      const startedA = performance.now();
      const error = await runner.financial((repos) => repos.wallets.lockById(a.id)).catch((e: unknown) => e);
      const waited = performance.now() - startedA;
      expect(error).toBeInstanceOf(LockTimeoutError);
      expect(waited).toBeGreaterThanOrEqual(1_900);
      expect(waited).toBeLessThan(4_000);
    } finally {
      release();
      await holding;
      await holder.close();
    }
    await assertLedgerConsistent(a.id, b.id);
  }, 15_000);
});
