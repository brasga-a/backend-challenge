import { type LockObserver, LockTiming, type MonotonicClock, PERFORMANCE_CLOCK, type PendingClaim, type Repositories, type TransactionRunner } from '../../../application/ports';
import { classifyPersistenceError } from '../../../application/persistence-error';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { FailureCode } from '../domain/failure-code';
import type { ReferenceRetryPolicy } from '../domain/reference-retry-policy';
import { type WagerTransaction, type WagerTransactionKind, WagerTransactionStatus } from '../domain/wager-transaction';
import type { Wallet } from '../../wallet/domain/wallet';
import { settleLockedPending } from './reference-settlement';

export const PENDING_BATCH_SIZE = 20;
export const PENDING_LEASE_MS = 30_000;

export type PendingResolution =
  | {
      type: 'RESOLVED';
      transactionId: string;
      status: WagerTransactionStatus;
      siblings: number;
      /** Irmãs e a própria, na ordem em que foram decididas (métrica `wager_transactions_total{source="worker"}`). */
      settled: { kind: WagerTransactionKind; status: WagerTransactionStatus }[];
    }
  | { type: 'SKIPPED'; transactionId: string; reason: 'NOT_PENDING' | 'LEASE_LOST' | 'NOT_FOUND' }
  | { type: 'FAILED'; transactionId: string }
  | { type: 'ERROR'; transactionId: string; error: unknown };

export interface PendingObserver extends LockObserver {
  resolved?(r: PendingResolution): void;
  /** Mesma métrica do fluxo principal (`reversal_unique_violation_total`, ADR-007; conformidade D-04). */
  reversalUniqueViolation?(): void;
  settlementUniqueViolation?(): void;
}

/**
 * ResolvePendingReferenceUseCase (ADR-009; design/01). Usado pelo PendingReferenceWorker de todas as instâncias.
 *   1. claim: pendentes vencidas `FOR UPDATE SKIP LOCKED` + lease de 30 s em `next_attempt_at`;
 *   2. por id, transação financeira própria: wallet FOR UPDATE → tx FOR UPDATE → revalida status e lease;
 *   3. irmãs mais antigas da mesma referência primeiro (D5), depois a pendência; `settleWager` decide.
 */
export class ResolvePendingReferenceUseCase {
  constructor(
    private readonly runner: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly retryPolicy: ReferenceRetryPolicy,
    private readonly observer: PendingObserver = {},
    private readonly monotonic: MonotonicClock = PERFORMANCE_CLOCK,
  ) {}

  async claim(limit = PENDING_BATCH_SIZE, leaseMs = PENDING_LEASE_MS): Promise<PendingClaim[]> {
    return this.runner.transaction((repos) => repos.transactions.claimDuePending(limit, leaseMs));
  }

  /** Um ciclo do worker: claim + resolução de cada id, em sequência. Devolve quantas foram pegas. */
  async runOnce(): Promise<number> {
    const claims = await this.claim();
    for (const claim of claims) this.observer.resolved?.(await this.resolve(claim));
    return claims.length;
  }

  async resolve(claim: PendingClaim): Promise<PendingResolution> {
    const first = await this.attempt(claim);
    if (first.type !== 'UNIQUE_RETRY') return first.resolution;
    // 23505 em uq_tx_single_reversal/settlement (conformidade D-04; ADR-007/014): reexecuta uma vez na hora, sob
    // o lock; a checagem de domínio agora vê a reversão/o resultado e decide ALREADY_REVERSED/ALREADY_SETTLED
    const second = await this.attempt(claim);
    if (second.type !== 'UNIQUE_RETRY') return second.resolution;
    return { type: 'ERROR', transactionId: claim.id, error: second.error };
  }

  private async attempt(
    claim: PendingClaim,
  ): Promise<{ type: 'DONE'; resolution: PendingResolution } | { type: 'UNIQUE_RETRY'; error: unknown }> {
    const timing = new LockTiming(this.monotonic, this.observer);
    try {
      const resolution = await this.runner.financial((repos) => this.resolveLocked(repos, claim, timing), {
        walletId: claim.walletId,
      });
      timing.released();
      return { type: 'DONE', resolution };
    } catch (error) {
      timing.released();
      const type = classifyPersistenceError(error).type;
      if (type === 'ALREADY_REVERSED_RETRY') {
        this.observer.reversalUniqueViolation?.();
        return { type: 'UNIQUE_RETRY', error };
      }
      if (type === 'ALREADY_SETTLED_RETRY') {
        this.observer.settlementUniqueViolation?.();
        return { type: 'UNIQUE_RETRY', error };
      }
      if (type === 'LOCK_TIMEOUT') this.observer.lockTimeout?.();
      if (type === 'INVARIANT') return { type: 'DONE', resolution: await this.recordFailed(claim, error) };
      // transitório: o lease vence e outra rodada tenta de novo (ADR-009)
      return { type: 'DONE', resolution: { type: 'ERROR', transactionId: claim.id, error } };
    }
  }

  private async resolveLocked(repos: Repositories, claim: PendingClaim, timing: LockTiming): Promise<PendingResolution> {
    const wallet = await timing.lock(() => repos.wallets.lockById(claim.walletId)); // mesma ordem do fluxo principal (ADR-001)
    const tx = await repos.transactions.lockById(claim.id);
    if (!wallet || !tx) return { type: 'SKIPPED', transactionId: claim.id, reason: 'NOT_FOUND' };
    if (tx.status !== WagerTransactionStatus.PendingReference) return { type: 'SKIPPED', transactionId: claim.id, reason: 'NOT_PENDING' };
    if (tx.nextAttemptAt?.getTime() !== claim.lease.getTime()) {
      return { type: 'SKIPPED', transactionId: claim.id, reason: 'LEASE_LOST' }; // ADR-009 R1
    }

    // irmãs só quando a referência já chegou e é terminal: senão cada uma esperaria de novo e gastaria uma tentativa
    // fora da sua vez
    const refExt = tx.referenceExternalTransactionId;
    const reference = refExt === undefined ? undefined : await repos.transactions.findByExternal(tx.providerId, refExt);
    const siblings = reference?.isTerminal() ? await repos.transactions.lockOlderPendingSiblings(tx) : [];
    for (const sibling of siblings) await this.settle(repos, sibling, wallet);
    await this.settle(repos, tx, wallet);
    const settled = [...siblings, tx].map((t) => ({ kind: t.kind, status: t.status }));
    return { type: 'RESOLVED', transactionId: tx.id, status: tx.status, siblings: siblings.length, settled };
  }

  private settle(repos: Repositories, tx: WagerTransaction, wallet: Wallet): Promise<void> {
    return settleLockedPending(repos, tx, wallet, { clock: this.clock, ids: this.ids, retryPolicy: this.retryPolicy });
  }

  /** ADR-010 §3: violação de invariante → a pendência vira FAILED numa transação nova, sem ledger nem evento. */
  private async recordFailed(claim: PendingClaim, cause: unknown): Promise<PendingResolution> {
    try {
      await this.runner.transaction(async (repos) => {
        const tx = await repos.transactions.lockById(claim.id);
        if (!tx || tx.status !== WagerTransactionStatus.PendingReference) return;
        tx.fail(FailureCode.InternalInvariantViolation);
        await repos.transactions.updatePending(tx);
      });
      return { type: 'FAILED', transactionId: claim.id };
    } catch (error) {
      return { type: 'ERROR', transactionId: claim.id, error: new AggregateError([error, cause], 'gravação de FAILED falhou') };
    }
  }
}
