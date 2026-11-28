/**
 * Erros da camada de aplicação (ADR-010 §1). Sem dependência de framework.
 * Rejeições de negócio NÃO são exceções: viram transação REJECTED (domínio). Estes erros são de request,
 * conflito, infraestrutura ou invariante.
 */
export abstract class ApplicationError extends Error {
  abstract readonly code: string;
  protected constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** 422 com envelope de erro; não persiste nada e não reserva a key (ADR-004 Decision 7). */
export class WalletNotFoundError extends ApplicationError {
  readonly code = 'WALLET_NOT_FOUND';
  constructor(walletId: string) {
    super(`wallet ${walletId} não encontrada`);
  }
}

/** 409 (ADR-004 Decision 5). */
export class IdempotencyConflictError extends ApplicationError {
  readonly code = 'IDEMPOTENCY_CONFLICT';
  constructor(message: string) {
    super(message);
  }
}

/** 409 (spec/03, INV-F13). */
export class WalletAlreadyExistsError extends ApplicationError {
  readonly code = 'WALLET_ALREADY_EXISTS';
  constructor() {
    super('já existe wallet para este player e moeda');
  }
}

/** 404 em consultas (spec/03). */
export class NotFoundError extends ApplicationError {
  readonly code = 'NOT_FOUND';
  constructor(message: string) {
    super(message);
  }
}

/** 401 (spec/03; plano do G5, D1): sem token, token malformado, assinatura/claims inválidas ou expirado. */
export class UnauthenticatedError extends ApplicationError {
  readonly code = 'UNAUTHENTICATED';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
  }
}

/** 403 (spec/03; plano do G5, D1): papel insuficiente ou `providerId` diferente do token. */
export class ForbiddenError extends ApplicationError {
  readonly code = 'FORBIDDEN';
  constructor(message: string) {
    super(message);
  }
}

/** Códigos de request da ADR-010 §1 que saem como 400. */
export type RequestValidationCode = 'VALIDATION_ERROR' | 'INVALID_MONEY' | 'KIND_NOT_ALLOWED' | 'IDEMPOTENCY_KEY_REQUIRED';

/** 400 (payload, header, cursor inválido etc.). Não persiste nada. */
export class RequestValidationError extends ApplicationError {
  constructor(
    message: string,
    readonly code: RequestValidationCode = 'VALIDATION_ERROR',
  ) {
    super(message);
  }
}

/** 503 + Retry-After (ADR-010): conexão, pool, statement timeout. */
export class TransientError extends ApplicationError {
  readonly code = 'TRANSIENT_UNAVAILABLE';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
  }
}

/** 503 + Retry-After: lock_timeout (55P03) na wallet (ADR-001). */
export class LockTimeoutError extends ApplicationError {
  readonly code = 'LOCK_TIMEOUT';
  constructor(cause?: unknown) {
    super('lock da wallet não obtido dentro do lock_timeout', { cause });
  }
}

/** 500 / FAILED (ADR-010 §3): CHECK/trigger violado, 23505 inesperado, affectedRows ≠ 1, inbox sem tx. */
export class InvariantViolationError extends ApplicationError {
  readonly code = 'INTERNAL_INVARIANT_VIOLATION';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
  }
}

/**
 * Erro do banco já normalizado pela infraestrutura (código SQLSTATE + constraint), para a aplicação decidir
 * sem conhecer o driver.
 */
export class DatabaseError extends ApplicationError {
  readonly code = 'DATABASE_ERROR';
  constructor(
    readonly sqlState: string | undefined,
    readonly constraint: string | undefined,
    cause: unknown,
  ) {
    super(`erro do banco${sqlState ? ` ${sqlState}` : ''}${constraint ? ` (${constraint})` : ''}`, { cause });
  }
}

/**
 * `code` do envelope da ADR-010 para um erro que escapou do use case (label de métrica e campo de log; plano do
 * G6, D8). Erro desconhecido ou de banco não classificado → `INTERNAL_INVARIANT_VIOLATION`, como no HTTP.
 */
export function errorCodeOf(error: unknown): string {
  if (error instanceof ApplicationError && !(error instanceof DatabaseError)) return error.code;
  return 'INTERNAL_INVARIANT_VIOLATION';
}
