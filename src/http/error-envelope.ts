import { HttpException, HttpStatus } from '@nestjs/common';
import {
  ApplicationError,
  DatabaseError,
  ForbiddenError,
  IdempotencyConflictError,
  InvariantViolationError,
  LockTimeoutError,
  NotFoundError,
  RequestValidationError,
  TransientError,
  UnauthenticatedError,
  WalletAlreadyExistsError,
  WalletNotFoundError,
} from '../application/errors';
import { classifyPersistenceError } from '../application/persistence-error';
import { DomainError, InvalidMoneyError, InvalidWagerTransactionError } from '../shared/errors';

export interface ErrorEnvelope {
  error: { code: string; message: string; retryable: boolean; correlationId: string };
}

export interface MappedError {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
}

const INTERNAL = 'INTERNAL_INVARIANT_VIOLATION';
/**
 * 503 com mensagem fixa por código: a mensagem do erro pode vir do driver ou do pool (SQL, valores, host) e não
 * vai para o provedor (plano do G8, D14). O detalhe fica no log.
 */
const transient = (code: string, _detail?: string): MappedError => ({
  status: 503,
  code,
  message:
    code === 'LOCK_TIMEOUT'
      ? 'wallet ocupada; reenvie com a mesma Idempotency-Key'
      : 'serviço temporariamente indisponível; reenvie com a mesma Idempotency-Key',
  retryable: true,
});

/** Tabela de status de spec/03 e ADR-010 §2: o status decide se pode reenviar; o code diz por quê. */
export function mapError(error: unknown): MappedError {
  if (error instanceof UnauthenticatedError) return { status: 401, code: error.code, message: error.message, retryable: false };
  if (error instanceof ForbiddenError) return { status: 403, code: error.code, message: error.message, retryable: false };
  if (error instanceof RequestValidationError) return { status: 400, code: error.code, message: error.message, retryable: false };
  if (error instanceof InvalidMoneyError) return { status: 400, code: error.code, message: error.message, retryable: false };
  if (error instanceof InvalidWagerTransactionError) {
    return { status: 400, code: error.code, message: error.message, retryable: false };
  }
  if (error instanceof NotFoundError) return { status: 404, code: error.code, message: error.message, retryable: false };
  if (error instanceof IdempotencyConflictError || error instanceof WalletAlreadyExistsError) {
    return { status: 409, code: error.code, message: error.message, retryable: false };
  }
  if (error instanceof WalletNotFoundError) return { status: 422, code: error.code, message: error.message, retryable: false };
  if (error instanceof LockTimeoutError || error instanceof TransientError) return transient(error.code, error.message);
  if (error instanceof InvariantViolationError) return { status: 500, code: INTERNAL, message: error.message, retryable: false };
  if (error instanceof DatabaseError) {
    const action = classifyPersistenceError(error);
    if (action.type === 'LOCK_TIMEOUT') return transient('LOCK_TIMEOUT', error.message);
    if (action.type === 'TRANSIENT') return transient('TRANSIENT_UNAVAILABLE', error.message);
    return { status: 500, code: INTERNAL, message: 'erro interno', retryable: false };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    if (status === HttpStatus.NOT_FOUND) return { status, code: 'NOT_FOUND', message: 'rota não encontrada', retryable: false };
    if (status >= 400 && status < 500) return { status, code: 'VALIDATION_ERROR', message: error.message, retryable: false };
    if (status === HttpStatus.SERVICE_UNAVAILABLE) return transient('TRANSIENT_UNAVAILABLE', error.message);
  }
  if (error instanceof ApplicationError || error instanceof DomainError) {
    return { status: 500, code: INTERNAL, message: 'erro interno', retryable: false };
  }
  return { status: 500, code: INTERNAL, message: 'erro interno', retryable: false };
}

export function envelope(mapped: MappedError, correlationId: string): ErrorEnvelope {
  return { error: { code: mapped.code, message: mapped.message, retryable: mapped.retryable, correlationId } };
}
