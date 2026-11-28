import {
  IdempotencyConflictError,
  LockTimeoutError,
  RequestValidationError,
  TransientError,
  WalletNotFoundError,
} from '../../../application/errors';
import { InvalidMoneyError, InvalidWagerTransactionError } from '../../../shared/errors';
import type { WagerResult } from '../../wagering/application/wager-result';
import { WagerTransactionStatus } from '../../wagering/domain/wager-transaction';

/** Destino de uma mensagem (ADR-011 § Tabela de destino). */
export type ConsumerAction =
  | { type: 'ACK' }
  | { type: 'ACK_WALLET_NOT_FOUND' }
  | { type: 'DLQ'; errorCode: string }
  | { type: 'RETRY'; delaySeconds: number; reason: string };

export type ConsumerAttempt =
  | { kind: 'invalid'; code: string }
  | { kind: 'result'; result: WagerResult }
  | { kind: 'error'; error: unknown };

/** Backoff de visibilidade (ADR-011): `min(2^ApproximateReceiveCount, teto)` segundos. */
export function retryDelaySeconds(receiveCount: number, maxDelaySeconds: number): number {
  const exponent = Math.min(Math.max(receiveCount, 1), 30);
  return Math.min(2 ** exponent, maxDelaySeconds);
}

/**
 * Função pura: o que fazer com a mensagem depois de uma tentativa.
 * - processada, rejeitada (negócio), pendente ou replay → ack;
 * - WALLET_NOT_FOUND → ack + warn (negócio, ADR-004 Decision 7);
 * - schema, money, OPENING, conflito, FAILED → DLQ explícita (permanente);
 * - transitório e qualquer erro não classificado (plano do G4, D2) → retry com backoff; o redrive termina.
 */
export function classifyConsumerOutcome(attempt: ConsumerAttempt, receiveCount: number, maxDelaySeconds: number): ConsumerAction {
  const retry = (reason: string): ConsumerAction => ({
    type: 'RETRY',
    delaySeconds: retryDelaySeconds(receiveCount, maxDelaySeconds),
    reason,
  });
  switch (attempt.kind) {
    case 'invalid':
      return { type: 'DLQ', errorCode: attempt.code };
    case 'result': {
      const status = attempt.result.transaction.status;
      if (status === WagerTransactionStatus.Failed) return { type: 'DLQ', errorCode: 'INTERNAL_INVARIANT_VIOLATION' };
      if (status === WagerTransactionStatus.Pending) return retry('PENDING_NOT_PERSISTED');
      return { type: 'ACK' };
    }
    case 'error': {
      const { error } = attempt;
      if (error instanceof WalletNotFoundError) return { type: 'ACK_WALLET_NOT_FOUND' };
      if (error instanceof IdempotencyConflictError) return { type: 'DLQ', errorCode: error.code };
      if (error instanceof RequestValidationError) return { type: 'DLQ', errorCode: error.code };
      if (error instanceof InvalidMoneyError || error instanceof InvalidWagerTransactionError) {
        return { type: 'DLQ', errorCode: error.code };
      }
      if (error instanceof LockTimeoutError) return retry('LOCK_TIMEOUT');
      if (error instanceof TransientError) return retry('TRANSIENT_UNAVAILABLE');
      return retry('UNCLASSIFIED');
    }
  }
}
