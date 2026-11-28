import { Money } from '../../../shared/money';
import { LedgerDirection, WalletLedgerEntry } from '../domain/ledger-entry';
import { Wallet } from '../domain/wallet';
import type { LedgerEntryRow, WalletRow } from './wallet.rows';

/** char(3) pode vir com espaços à direita de alguns drivers; o domínio exige o código exato. */
const code = (currency: string): string => currency.trim();

export const WalletMapper = {
  toDomain(row: WalletRow): Wallet {
    const currency = code(row.currency);
    return Wallet.rehydrate({
      id: row.id,
      playerId: row.playerId,
      currency,
      balance: Money.fromStored(row.balanceAmount, currency),
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ownerProviderId: row.ownerProviderId ?? undefined,
    });
  },

  toRow(wallet: Wallet): WalletRow {
    return {
      id: wallet.id,
      playerId: wallet.playerId,
      currency: wallet.currency,
      balanceAmount: wallet.balance.toJSON().amount,
      version: wallet.version,
      createdAt: wallet.createdAt,
      updatedAt: wallet.updatedAt,
      ownerProviderId: wallet.ownerProviderId ?? null,
    };
  },
};

export const LedgerEntryMapper = {
  toDomain(row: LedgerEntryRow): WalletLedgerEntry {
    const currency = code(row.currency);
    return WalletLedgerEntry.rehydrate({
      id: row.id,
      walletId: row.walletId,
      transactionId: row.transactionId,
      walletVersion: row.walletVersion,
      direction: row.direction === 'CREDIT' ? LedgerDirection.Credit : LedgerDirection.Debit,
      money: Money.fromStored(row.amount, currency),
      balanceBefore: Money.fromStored(row.balanceBefore, currency),
      balanceAfter: Money.fromStored(row.balanceAfter, currency),
      createdAt: row.createdAt,
    });
  },

  toRow(entry: WalletLedgerEntry): LedgerEntryRow {
    return {
      id: entry.id,
      walletId: entry.walletId,
      transactionId: entry.transactionId,
      walletVersion: entry.walletVersion,
      direction: entry.direction,
      amount: entry.money.toJSON().amount,
      currency: entry.money.currency,
      balanceBefore: entry.balanceBefore.toJSON().amount,
      balanceAfter: entry.balanceAfter.toJSON().amount,
      createdAt: entry.createdAt,
    };
  },
};
