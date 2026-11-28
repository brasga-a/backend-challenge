import { logEvent, describeError } from '../../../infrastructure/log';
import { addLogContext } from '../../../infrastructure/log-context';
import type { WagerDecision, WagerFailure } from '../application/instrumented-wager-processor';

/**
 * Linha `info` da decisão final (design/03): status, failureCode, kind, replay. Sem valores monetários.
 */
export function logWagerDecision({ source, result, seconds }: WagerDecision): void {
  const tx = result.transaction;
  addLogContext({ transactionId: tx.id, walletId: tx.walletId, providerId: tx.providerId });
  logEvent('info', 'wager.decided', {
    source,
    transactionId: tx.id,
    walletId: tx.walletId,
    providerId: tx.providerId,
    kind: tx.kind,
    status: tx.status,
    failureCode: tx.failureCode ?? null,
    replay: result.idempotentReplay,
    durationMs: Math.round(seconds * 1000),
  });
}

/** Erro que escapou do use case: `warn` para os previstos (conflito, lock, transitório), `error` para o resto. */
export function logWagerFailure({ source, code, error, seconds }: WagerFailure): void {
  const expected = ['IDEMPOTENCY_CONFLICT', 'WALLET_NOT_FOUND', 'LOCK_TIMEOUT', 'TRANSIENT_UNAVAILABLE'].includes(code);
  logEvent(expected ? 'warn' : 'error', 'wager.failed', {
    source,
    code,
    error: describeError(error),
    durationMs: Math.round(seconds * 1000),
  });
}
