import type { InboxMessage } from '../modules/messaging/domain/inbox-message';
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
  /** Grava o dono recém-definido: `UPDATE … WHERE id = ? AND owner_provider_id IS NULL`; ≠ 1 linha → invariante. */
  saveOwner(wallet: Wallet): Promise<void>;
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
  /** WIN/LOSS PROCESSED que referencia a transação (ADR-014). */
  hasProcessedSettlement(referenceTransactionId: string): Promise<boolean>;
  /** WIN/LOSS PROCESSED que referencia a BET e ainda não foi desfeito por ROLLBACK PROCESSED (ADR-007 R1). */
  hasActiveSettlement(betId: string): Promise<boolean>;
  /** `SELECT … FOR UPDATE` da transação (worker de pendências, depois do lock da wallet; ADR-009). */
  lockById(id: string): Promise<WagerTransaction | undefined>;
  /**
   * Pendentes mais antigas da mesma `(provider, referência externa, wallet)`, em `(created_at, id)`, travadas
   * (ADR-009 § Ordem entre pendentes; plano do G4, D5).
   */
  lockOlderPendingSiblings(tx: WagerTransaction): Promise<WagerTransaction[]>;
  /** `UPDATE … WHERE id = ? AND status = 'PENDING_REFERENCE'`; affectedRows ≠ 1 → InvariantViolationError. */
  updatePending(tx: WagerTransaction): Promise<void>;
  /**
   * Claim do worker (ADR-009 passo 1): pendentes vencidas `FOR UPDATE SKIP LOCKED`, lease gravado em
   * `next_attempt_at` (truncado em milissegundos, para comparar com `Date`).
   */
  claimDuePending(limit: number, leaseMs: number): Promise<PendingClaim[]>;
}

export interface PendingClaim {
  id: string;
  walletId: string;
  lease: Date;
}

export interface OutboxRepository {
  insertMany(messages: OutboxMessage[]): Promise<void>;
}

export interface InboxRepository {
  /** `INSERT … ON CONFLICT DO NOTHING`: true se inseriu, false se o `(consumerName, messageId)` já existia. */
  insertIfAbsent(message: InboxMessage): Promise<boolean>;
  /** Hash de envelope gravado para o `(consumerName, messageId)` (ADR-004 Decision 1). */
  findHash(consumerName: string, messageId: string): Promise<string | undefined>;
  markProcessed(consumerName: string, messageId: string, at: Date): Promise<void>;
}

export interface Repositories {
  wallets: WalletRepository;
  ledger: LedgerRepository;
  transactions: WagerTransactionRepository;
  outbox: OutboxRepository;
  inbox: InboxRepository;
}

/**
 * Retrato de uma wallet para a reconciliação (design/01 § ReconcileWalletUseCase), lido numa transação
 * `REPEATABLE READ READ ONLY`. Valores como string (numeric → string → Money.fromStored, ADR-002 R6).
 */
export interface ReconciliationSnapshot {
  walletId: string;
  currency: string;
  storedAmount: string;
  walletVersion: number;
  /** Σ CREDIT − Σ DEBIT com escala 2; só confiável quando `aggregateInRange`. */
  calculatedAmount: string;
  /** |Σ| cabe em numeric(20,2) (D14). */
  aggregateInRange: boolean;
  entryCount: number;
  firstVersion: number | null;
  firstKind: string | null;
  firstBalanceBefore: string | null;
  lastVersion: number | null;
  /** Lançamentos cujo `balance_before` ≠ `balance_after` do anterior. */
  chainBreaks: number;
  /** Lançamentos cuja versão ≠ anterior + 1. */
  versionGaps: number;
}

/** Leitura da reconciliação; não altera nada. `undefined` = wallet inexistente. */
export interface ReconciliationReader {
  snapshot(walletId: string): Promise<ReconciliationSnapshot | undefined>;
}

/**
 * Relógio monotônico para medir durações (plano do G6, D7): `Clock` é relógio de parede e pode andar para trás.
 * Fica em `application/` porque `shared/` não muda no G6.
 */
export interface MonotonicClock {
  /** Segundos desde um ponto arbitrário, só para subtrair. */
  nowSeconds(): number;
}

export const PERFORMANCE_CLOCK: MonotonicClock = { nowSeconds: () => performance.now() / 1000 };

/**
 * Tempo do lock da wallet (ADR-001 R2; design/03): espera = duração do `SELECT … FOR UPDATE`; segurado = do
 * lock até o fim da transação (commit ou rollback). `lockTimeout` = 55P03 (`wallet_lock_timeouts_total`).
 */
export interface LockObserver {
  lockAcquired?(waitSeconds: number): void;
  lockReleased?(holdSeconds: number): void;
  lockTimeout?(): void;
}

/** Instantes de uma tentativa, preenchidos dentro da transação e lidos fora dela. */
export class LockTiming {
  private acquiredAt: number | undefined;

  constructor(
    private readonly clock: MonotonicClock,
    private readonly observer: LockObserver,
  ) {}

  /** Mede o `lockById` e marca o instante do lock. Sem linha (`undefined`), não há lock: nada é medido. */
  async lock<T>(acquire: () => Promise<T | undefined>): Promise<T | undefined> {
    const start = this.clock.nowSeconds();
    const result = await acquire();
    if (result === undefined) return result;
    this.acquiredAt = this.clock.nowSeconds();
    this.observer.lockAcquired?.(this.acquiredAt - start);
    return result;
  }

  /** Chamado depois do fim da transação; não faz nada se o lock não foi obtido. */
  released(): void {
    if (this.acquiredAt === undefined) return;
    this.observer.lockReleased?.(this.clock.nowSeconds() - this.acquiredAt);
    this.acquiredAt = undefined;
  }
}

export interface FinancialOptions {
  /**
   * Wallet que a transação vai travar. Com ela, a transação passa antes por um portão por wallet da instância
   * (plano do G8, D9): só uma por wallet pega conexão do pool; as outras esperam fora do pool.
   */
  walletId?: string;
}

export interface TransactionRunner {
  /**
   * Transação financeira: `em.fork()` novo, READ COMMITTED, `SET LOCAL lock_timeout = '2s'` e
   * `statement_timeout = '5s'` (ADR-001). Erros do banco saem normalizados (DatabaseError, LockTimeoutError…).
   */
  financial<T>(work: (repos: Repositories) => Promise<T>, options?: FinancialOptions): Promise<T>;
  /** Transação comum (criação de wallet, gravação de FAILED). */
  transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
  /** Leituras fora de transação, num fork próprio. */
  read<T>(work: (repos: Repositories) => Promise<T>): Promise<T>;
}
