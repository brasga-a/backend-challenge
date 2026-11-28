import { describe, expect, test } from 'bun:test';
import { CurrencyMismatchError, InvalidLedgerEntryError, InvalidWalletError } from '../../src/shared/errors';
import { Money } from '../../src/shared/money';
import { LedgerDirection, WalletLedgerEntry } from '../../src/modules/wallet/domain/ledger-entry';
import { Wallet } from '../../src/modules/wallet/domain/wallet';
import { brl, openWallet, PLAYER, T0, WALLET } from '../support/domain-fixtures';

const mv = (n: number) => ({ transactionId: `t${n}`, ledgerEntryId: `e${n}`, at: new Date(T0.getTime() + n) });

describe('Wallet.open', () => {
  test('saldo zero: versão 1, sem lançamento', () => {
    const { wallet, openingEntry } = Wallet.open({ id: WALLET, playerId: PLAYER, initialBalance: brl('0.00'), now: T0 });
    expect(wallet.version).toBe(1);
    expect(wallet.balance.toString()).toBe('0.00');
    expect(openingEntry).toBeUndefined();
  });

  test('saldo positivo: versão 1 e um lançamento CREDIT de abertura com versão 1', () => {
    const { wallet, openingEntry } = Wallet.open({
      id: WALLET,
      playerId: PLAYER,
      initialBalance: brl('1000.00'),
      now: T0,
      opening: { transactionId: 'open-tx', ledgerEntryId: 'open-e' },
    });
    expect(wallet.version).toBe(1);
    expect(openingEntry?.direction).toBe(LedgerDirection.Credit);
    expect(openingEntry?.balanceBefore.toString()).toBe('0.00');
    expect(openingEntry?.balanceAfter.toString()).toBe('1000.00');
    expect(openingEntry?.walletVersion).toBe(1);
  });

  test('saldo positivo sem transação de abertura é erro', () => {
    expect(() => Wallet.open({ id: WALLET, playerId: PLAYER, initialBalance: brl('1.00'), now: T0 })).toThrow(
      InvalidWalletError,
    );
  });

  test('saldo inicial negativo é erro', () => {
    expect(() =>
      Wallet.open({ id: WALLET, playerId: PLAYER, initialBalance: Money.fromStored('-1.00', 'BRL'), now: T0 }),
    ).toThrow(InvalidWalletError);
  });

  test('saldo inicial negativo com transação de abertura também é InvalidWalletError', () => {
    expect(() =>
      Wallet.open({
        id: WALLET,
        playerId: PLAYER,
        initialBalance: Money.fromStored('-1.00', 'BRL'),
        now: T0,
        opening: { transactionId: 'o-tx', ledgerEntryId: 'o-e' },
      }),
    ).toThrow(InvalidWalletError);
  });
});

describe('Wallet.debit / credit', () => {
  test('débito gera lançamento coerente e incrementa versão', () => {
    const w = openWallet('100.00');
    const r = w.debit(brl('80.00'), mv(1));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(w.balance.toString()).toBe('20.00');
    expect(w.version).toBe(2);
    expect(r.entry.balanceBefore.toString()).toBe('100.00');
    expect(r.entry.balanceAfter.toString()).toBe('20.00');
    expect(r.entry.walletVersion).toBe(2);
    expect(r.entry.isBalanced()).toBe(true);
  });

  test('débito e crédito atualizam updatedAt para o instante do movimento', () => {
    const w = openWallet('100.00');
    w.debit(brl('10.00'), mv(1));
    expect(w.updatedAt.getTime()).toBe(mv(1).at.getTime());
    w.credit(brl('10.00'), mv(2));
    expect(w.updatedAt.getTime()).toBe(mv(2).at.getTime());
  });

  test('débito até zero é permitido', () => {
    const w = openWallet('25.00');
    expect(w.debit(brl('25.00'), mv(1)).ok).toBe(true);
    expect(w.balance.isZero()).toBe(true);
  });

  test('saldo insuficiente: rejeição sem alterar saldo, versão nem updatedAt', () => {
    const w = openWallet('100.00');
    w.debit(brl('80.00'), mv(1));
    const before = { balance: w.balance.toString(), version: w.version, updatedAt: w.updatedAt.getTime() };
    const r = w.debit(brl('80.00'), mv(2));
    expect(r).toEqual({ ok: false, reason: 'INSUFFICIENT_FUNDS' });
    expect({ balance: w.balance.toString(), version: w.version, updatedAt: w.updatedAt.getTime() }).toEqual(before);
  });

  test('crédito', () => {
    const w = openWallet('10.00');
    const e = w.credit(brl('5.50'), mv(1));
    expect(w.balance.toString()).toBe('15.50');
    expect(e.direction).toBe(LedgerDirection.Credit);
    expect(w.version).toBe(2);
  });

  test('moeda diferente lança CurrencyMismatchError e não altera estado', () => {
    const w = openWallet('10.00');
    const usd = Money.from({ amount: '1.00', currency: 'USD' });
    expect(() => w.debit(usd, mv(1))).toThrow(CurrencyMismatchError);
    expect(() => w.credit(usd, mv(2))).toThrow(CurrencyMismatchError);
    expect(w.version).toBe(1);
    expect(w.balance.toString()).toBe('10.00');
  });

  test('valor zero não gera lançamento (erro) e não altera estado', () => {
    const w = openWallet('10.00');
    expect(() => w.credit(brl('0.00'), mv(1))).toThrow(InvalidLedgerEntryError);
    expect(w.version).toBe(1);
  });

  test('versão só muda quando o saldo muda; saldo = soma do ledger', () => {
    const w = openWallet('100.00');
    const entries: WalletLedgerEntry[] = [];
    const ops: Array<['D' | 'C', string]> = [['D', '30.00'], ['C', '10.00'], ['D', '200.00'], ['D', '80.00'], ['C', '0.01']];
    ops.forEach(([op, amount], i) => {
      if (op === 'C') entries.push(w.credit(brl(amount), mv(i)));
      else {
        const r = w.debit(brl(amount), mv(i));
        if (r.ok) entries.push(r.entry);
      }
    });
    expect(w.version).toBe(1 + entries.length);
    const sum = entries.reduce(
      (acc, e) => (e.direction === LedgerDirection.Credit ? acc.add(e.money) : acc.subtract(e.money)),
      brl('100.00'),
    );
    expect(sum.equals(w.balance)).toBe(true);
    expect(w.balance.toString()).toBe('0.01');
  });

  test('rehydrate reconstrói estado sem validar', () => {
    const w = Wallet.rehydrate({
      id: WALLET,
      playerId: PLAYER,
      currency: 'BRL',
      balance: brl('5.00'),
      version: 7,
      createdAt: T0,
      updatedAt: T0,
    });
    expect(w.version).toBe(7);
    expect(w.balance.toString()).toBe('5.00');
  });
});

describe('WalletLedgerEntry', () => {
  const base = {
    id: 'e',
    walletId: WALLET,
    transactionId: 't',
    walletVersion: 2,
    direction: LedgerDirection.Debit,
    money: brl('10.00'),
    balanceBefore: brl('30.00'),
    balanceAfter: brl('20.00'),
    createdAt: T0,
  };

  test('válido e congelado (imutabilidade estrutural)', () => {
    const e = WalletLedgerEntry.create(base);
    expect(e.isBalanced()).toBe(true);
    expect(Object.isFrozen(e)).toBe(true);
    expect(() => {
      (e as unknown as { walletVersion: number }).walletVersion = 9;
    }).toThrow();
  });

  test.each([
    ['aritmética errada', { balanceAfter: brl('21.00') }],
    ['valor zero', { money: brl('0.00'), balanceAfter: brl('30.00') }],
    ['saldo negativo', { balanceBefore: brl('5.00'), balanceAfter: Money.fromStored('-5.00', 'BRL') }],
    ['moeda diferente', { balanceAfter: Money.from({ amount: '20.00', currency: 'USD' }) }],
    ['moeda diferente em balanceBefore', { balanceBefore: Money.from({ amount: '30.00', currency: 'USD' }) }],
    ['versão inválida', { walletVersion: 0 }],
    ['versão fracionária', { walletVersion: 1.5 }],
  ])('rejeita %s com InvalidLedgerEntryError', (_l, change) => {
    expect(() => WalletLedgerEntry.create({ ...base, ...change })).toThrow(InvalidLedgerEntryError);
  });
});
