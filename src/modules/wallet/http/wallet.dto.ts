import type { ReconciliationReport } from '../application/reconcile-wallet';
import type { MoneyProps } from '../../../shared/money';
import type { WalletLedgerEntry } from '../domain/ledger-entry';
import type { Wallet } from '../domain/wallet';

export interface WalletDto {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntryDto {
  id: string;
  walletId: string;
  transactionId: string;
  walletVersion: number;
  direction: string;
  money: MoneyProps;
  balanceBefore: MoneyProps;
  balanceAfter: MoneyProps;
  createdAt: string;
}

export function toWalletDto(wallet: Wallet): WalletDto {
  return {
    id: wallet.id,
    playerId: wallet.playerId,
    balance: wallet.balance.toJSON(),
    version: wallet.version,
    createdAt: wallet.createdAt.toISOString(),
    updatedAt: wallet.updatedAt.toISOString(),
  };
}

/** spec/03 POST /wallets: 201 `{ id, playerId, balance, version }`. */
export function toCreatedWalletDto(wallet: Wallet): Pick<WalletDto, 'id' | 'playerId' | 'balance' | 'version'> {
  return { id: wallet.id, playerId: wallet.playerId, balance: wallet.balance.toJSON(), version: wallet.version };
}

export function toLedgerEntryDto(entry: WalletLedgerEntry): LedgerEntryDto {
  return {
    id: entry.id,
    walletId: entry.walletId,
    transactionId: entry.transactionId,
    walletVersion: entry.walletVersion,
    direction: entry.direction,
    money: entry.money.toJSON(),
    balanceBefore: entry.balanceBefore.toJSON(),
    balanceAfter: entry.balanceAfter.toJSON(),
    createdAt: entry.createdAt.toISOString(),
  };
}

/** README §9 + `chainConsistent` (spec/03) + `reason` só quando há (D14). */
export function toReconciliationDto(r: ReconciliationReport) {
  return {
    walletId: r.walletId,
    storedBalance: r.storedBalance.toJSON(),
    calculatedBalance: r.calculatedBalance?.toJSON() ?? null,
    difference: r.difference?.toJSON() ?? null,
    consistent: r.consistent,
    chainConsistent: r.chainConsistent,
    checkedEntries: r.checkedEntries,
    ...(r.reason === undefined ? {} : { reason: r.reason }),
  };
}
