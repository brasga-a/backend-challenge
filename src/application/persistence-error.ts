import { DatabaseError, InvariantViolationError, LockTimeoutError, TransientError } from './errors';

/**
 * O que fazer com um erro que saiu do `transactional` (design/01 § Erros; ADR-004 Decision 6; ADR-007; ADR-010).
 * Função pura: decide só por SQLSTATE + nome da constraint.
 */
export type PersistenceErrorAction =
  | { type: 'RETRY_ONCE'; constraint: string } // 23505 em uq_tx_provider_key / uq_tx_provider_external
  | { type: 'ALREADY_REVERSED_RETRY' } // 23505 em uq_tx_single_reversal
  | { type: 'LOCK_TIMEOUT' } // 55P03
  | { type: 'TRANSIENT' } // 57014, conexão, pool
  | { type: 'INVARIANT' } // 23514, P0001, outro 23505, affectedRows ≠ 1
  | { type: 'UNKNOWN' }; // não é erro de persistência: propaga

const IDEMPOTENCY_CONSTRAINTS = new Set(['uq_tx_provider_key', 'uq_tx_provider_external']);
/** Classe 08 = conexão; 53 = recursos insuficientes; 57P0x = servidor encerrando. */
const TRANSIENT_STATES = new Set(['57014', '57P01', '57P02', '57P03', '53300', '53400']);

export function classifyPersistenceError(error: unknown): PersistenceErrorAction {
  if (error instanceof LockTimeoutError) return { type: 'LOCK_TIMEOUT' };
  if (error instanceof TransientError) return { type: 'TRANSIENT' };
  if (error instanceof InvariantViolationError) return { type: 'INVARIANT' };
  if (!(error instanceof DatabaseError)) return { type: 'UNKNOWN' };

  const { sqlState, constraint } = error;
  if (sqlState === '23505') {
    if (constraint !== undefined && IDEMPOTENCY_CONSTRAINTS.has(constraint)) return { type: 'RETRY_ONCE', constraint };
    if (constraint === 'uq_tx_single_reversal') return { type: 'ALREADY_REVERSED_RETRY' };
    return { type: 'INVARIANT' };
  }
  if (sqlState === '55P03') return { type: 'LOCK_TIMEOUT' };
  if (sqlState !== undefined && (TRANSIENT_STATES.has(sqlState) || sqlState.startsWith('08'))) return { type: 'TRANSIENT' };
  if (sqlState === '23514' || sqlState === 'P0001' || sqlState === '23503' || sqlState === '23502' || sqlState === '42501') {
    return { type: 'INVARIANT' };
  }
  if (sqlState === undefined) return { type: 'TRANSIENT' }; // sem SQLSTATE: falha de conexão/pool do driver
  return { type: 'INVARIANT' };
}
