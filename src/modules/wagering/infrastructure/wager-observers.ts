import { describeError, logEvent } from '../../../infrastructure/log';
import type { WagerMetrics } from '../../observability/metrics/wager-metrics';
import type { WagerOutcomeObserver } from '../application/instrumented-wager-processor';
import type { ProcessWagerObserver } from '../application/process-wager-transaction.use-case';
import type { PendingObserver } from '../application/resolve-pending-reference.use-case';
import { WagerTransactionStatus } from '../domain/wager-transaction';
import { PendingReferenceWorker } from './pending-reference.worker';
import { logWagerDecision, logWagerFailure } from './wager-logging';

/** Ganchos do use case (G4) ligados a log + métrica (plano do G6, passo 2). */
export function processWagerObserver(metrics: WagerMetrics): ProcessWagerObserver {
  return {
    uniqueRetry: (constraint) => {
      metrics.uniqueRetry(constraint);
      logEvent('warn', 'wager.unique_retry', { constraint });
    },
    ...uniqueViolationObserver(metrics),
    failed: (transactionId, cause) => logEvent('error', 'wager.invariant_violation', { transactionId, error: describeError(cause) }),
    failedWriteFailed: (cause) => logEvent('error', 'wager.failed_write_failed', { error: describeError(cause) }),
    inboxDuplicate: (messageId) => {
      metrics.inboxDuplicate();
      logEvent('info', 'inbox.duplicate', { messageId });
    },
    ...lockObserver(metrics),
  };
}

export function pendingObserver(metrics: WagerMetrics): PendingObserver {
  return {
    resolved: (r) => {
      if (r.type === 'RESOLVED') {
        // só decisões terminais contam (D5); reagendamento continua PENDING_REFERENCE
        for (const s of r.settled) {
          if (s.status !== WagerTransactionStatus.PendingReference) metrics.transactionDecided('worker', s.kind, s.status);
        }
      }
      PendingReferenceWorker.log(r);
    },
    ...uniqueViolationObserver(metrics),
    ...lockObserver(metrics),
  };
}

/** 23505 nos índices de reversão única (ADR-007) e de resultado único (ADR-014), no fluxo principal e no worker. */
function uniqueViolationObserver(metrics: WagerMetrics) {
  return {
    reversalUniqueViolation: () => {
      metrics.reversalUniqueViolation();
      logEvent('warn', 'wager.unique_retry', { constraint: 'uq_tx_single_reversal' });
    },
    settlementUniqueViolation: () => {
      metrics.settlementUniqueViolation();
      logEvent('warn', 'wager.unique_retry', { constraint: 'uq_tx_single_settlement' });
    },
  };
}

function lockObserver(metrics: WagerMetrics) {
  return {
    lockAcquired: (seconds: number) => metrics.lockWait(seconds),
    lockReleased: (seconds: number) => metrics.lockHold(seconds),
    lockTimeout: () => {
      metrics.lockTimeout();
      logEvent('warn', 'wallet.lock_timeout', {});
    },
  };
}

/**
 * Borda (controller e consumer): D5 (`wager_transactions_total` só sem replay), D6 (replay da inbox também conta
 * em `idempotent_replays_total{source="sqs"}`), D8 (status ou `code` da ADR-010 na duração).
 */
export function wagerOutcomeObserver(metrics: WagerMetrics): WagerOutcomeObserver {
  return {
    decided: (decision) => {
      const tx = decision.result.transaction;
      metrics.processed(decision.source, tx.status, decision.seconds);
      if (decision.result.idempotentReplay) metrics.replay(decision.source);
      else metrics.transactionDecided(decision.source, tx.kind, tx.status);
      logWagerDecision(decision);
    },
    failed: (failure) => {
      metrics.processed(failure.source, failure.code, failure.seconds);
      if (failure.code === 'IDEMPOTENCY_CONFLICT') metrics.conflict(failure.source);
      if (failure.code === 'WALLET_NOT_FOUND') metrics.walletMissing(failure.source);
      logWagerFailure(failure);
    },
  };
}
