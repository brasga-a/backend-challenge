/**
 * Taxonomia estável de falhas (ARCHITECTURE §8.1). Valores são contrato público — não renomear.
 */
export enum FailureCode {
  // ── rejeições de negócio (status REJECTED, persistidas, HTTP 422)
  InsufficientFunds = 'INSUFFICIENT_FUNDS',
  ReversalInsufficientFunds = 'REVERSAL_INSUFFICIENT_FUNDS',
  CurrencyMismatch = 'CURRENCY_MISMATCH',
  PlayerWalletMismatch = 'PLAYER_WALLET_MISMATCH',
  WalletNotFound = 'WALLET_NOT_FOUND',
  ReferenceNotFound = 'REFERENCE_NOT_FOUND',
  ReferenceMismatch = 'REFERENCE_MISMATCH',
  ReferenceKindNotAllowed = 'REFERENCE_KIND_NOT_ALLOWED',
  ReferenceNotProcessed = 'REFERENCE_NOT_PROCESSED',
  AmountMismatch = 'AMOUNT_MISMATCH',
  AlreadyReversed = 'ALREADY_REVERSED',
  /** WIN/LOSS sobre BET que já tem resultado (ADR-014). */
  ReferenceAlreadySettled = 'REFERENCE_ALREADY_SETTLED',
  /** Crédito que passaria do teto de `numeric(20,2)` (plano do G8, D3). */
  BalanceLimitExceeded = 'BALANCE_LIMIT_EXCEEDED',

  // ── falha permanente de infraestrutura (status FAILED)
  InternalInvariantViolation = 'INTERNAL_INVARIANT_VIOLATION',
}

/** Códigos de erro de protocolo (não persistidos como transação). */
export enum RequestErrorCode {
  ValidationError = 'VALIDATION_ERROR',
  InvalidMoney = 'INVALID_MONEY',
  KindNotAllowed = 'KIND_NOT_ALLOWED',
  IdempotencyKeyRequired = 'IDEMPOTENCY_KEY_REQUIRED',
  IdempotencyConflict = 'IDEMPOTENCY_CONFLICT',
  WalletAlreadyExists = 'WALLET_ALREADY_EXISTS',
  TransientUnavailable = 'TRANSIENT_UNAVAILABLE',
  LockTimeout = 'LOCK_TIMEOUT',
}
