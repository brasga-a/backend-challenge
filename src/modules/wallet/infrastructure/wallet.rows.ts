import { EntitySchema } from '@mikro-orm/core';

/**
 * Tipos de linha da infraestrutura (ADR-002 R4): o EntitySchema mapeia estes tipos, nunca as classes de domínio.
 * Dinheiro em duas colunas string (`numeric(20,2)` chega do driver como string; ADR-002 R6, INV-F01).
 */
export interface WalletRow {
  id: string;
  playerId: string;
  currency: string;
  balanceAmount: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** Migration 0003 (ADR-006 § Dono da wallet). */
  ownerProviderId: string | null;
}

export interface LedgerEntryRow {
  id: string;
  walletId: string;
  transactionId: string;
  walletVersion: number;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  currency: string;
  balanceBefore: string;
  balanceAfter: string;
  createdAt: Date;
}

export const WalletSchema = new EntitySchema<WalletRow>({
  name: 'WalletRow',
  tableName: 'wallets',
  properties: {
    id: { type: 'uuid', primary: true },
    playerId: { type: 'uuid' },
    currency: { type: 'string', columnType: 'char(3)' },
    balanceAmount: { type: 'string', columnType: 'numeric(20,2)' },
    version: { type: 'integer' },
    createdAt: { type: 'Date', columnType: 'timestamptz' },
    updatedAt: { type: 'Date', columnType: 'timestamptz' },
    ownerProviderId: { type: 'string', columnType: 'text', nullable: true },
  },
});

export const LedgerEntrySchema = new EntitySchema<LedgerEntryRow>({
  name: 'LedgerEntryRow',
  tableName: 'wallet_ledger_entries',
  properties: {
    id: { type: 'uuid', primary: true },
    walletId: { type: 'uuid' },
    transactionId: { type: 'uuid' },
    walletVersion: { type: 'integer' },
    direction: { type: 'string', columnType: 'ledger_direction' },
    amount: { type: 'string', columnType: 'numeric(20,2)' },
    currency: { type: 'string', columnType: 'char(3)' },
    balanceBefore: { type: 'string', columnType: 'numeric(20,2)' },
    balanceAfter: { type: 'string', columnType: 'numeric(20,2)' },
    createdAt: { type: 'Date', columnType: 'timestamptz' },
  },
});
