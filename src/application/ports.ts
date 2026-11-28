import type { OutboxMessage } from '../modules/messaging/domain/outbox-message';
import type { WagerTransaction } from '../modules/wagering/domain/wager-transaction';
import type { WalletLedgerEntry } from '../modules/wallet/domain/ledger-entry';
import type { Wallet } from '../modules/wallet/domain/wallet';

/** Portas de persistência (ARCHITECTURE §3): a aplicação depende só destas interfaces. */
export interface WalletRepository {
  /** `SELECT … FOR UPDATE`; precisa ser a primeira leitura da transação (ADR-001; ADR-002 R2). */
  lockById(id: string): Promise<Wallet | undefined>;
  findById(id: string): Promise<Wallet | undefined>;
  insert(wallet: Wallet): Promise<void>;
  /** `UPDATE … WHERE id = ? AND version = ?`; affectedRows ≠ 1 → InvariantViolationError (ADR-002 R3). */
  updateBalance(wallet: Wallet, expectedVersion: number): Promise<void>;
}

export interface LedgerRepository {
  insert(entry: WalletLedgerEntry): Promise<void>;
  /** Mais recente primeiro (`wallet_version DESC`), só versões menores que `beforeVersion`. */
  list(walletId: string, options: { beforeVersion?: number | undefined; limit: number }): Promise<WalletLedgerEntry[]>;
}

export interface WagerTransactionRepository {
  findById(id: string): Promise<WagerTransaction | undefined>;
  findByKey(providerId: string, idempotencyKey: string): Promise<WagerTransaction | undefined>;
  findByExternal(providerId: string, externalTransactionId: string): Promise<WagerTransaction | undefined>;
  insert(tx: WagerTransaction): Promise<void>;
  /** Já existe reversão PROCESSED para a referência (consultado sob o lock da wallet; ADR-007). */
  hasProcessedReversal(referenceTransactionId: string): Promise<boolean>;
}

export interface OutboxRepository {
  insertMany(messages: OutboxMessage[]): Promise<void>;
}

export interface Repositories {
  wallets: WalletRepository;
  ledger: LedgerRepository;
  transactions: WagerTransactionRepository;
  outbox: OutboxRepository;
}

export interface TransactionRunner {
  /**
   * Transação financeira: `em.fork()` novo, READ COMMITTED, `SET LOCAL lock_timeout = '2s'` e
   * `statement_timeout = '5s'` (ADR-001). Erros do banco saem normalizados (DatabaseError, LockTimeoutError…).
   */
  financial<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
  /** Transação comum (criação de wallet, gravação de FAILED). */
  transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
  /** Leituras fora de transação, num fork próprio. */
  read<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
}
