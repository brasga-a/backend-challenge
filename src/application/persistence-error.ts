import { DatabaseError, InvariantViolationError, LockTimeoutError, TransientError } from './errors';

/**
 * O que fazer com um erro que saiu do `transactional` (design/01 § Erros; ADR-004 Decision 6; ADR-007; ADR-010).
 * Função pura: decide só por SQLSTATE + nome da constraint.
 */
export type PersistenceErrorAction =
  | { type: 'RETRY_ONCE'; constraint: string } // 23505 em uq_tx_provider_key / uq_tx_provider_external
  | { type: 'ALREADY_REVERSED_RETRY' } // 23505 em uq_tx_single_reversal
  | { type: 'ALREADY_SETTLED_RETRY' } // 23505 em uq_tx_single_settlement (ADR-014)
  | { type: 'LOCK_TIMEOUT' } // 55P03
  | { type: 'TRANSIENT' } // 08/25/40/53/57/58, conexão, pool, código desconhecido
  | { type: 'INVARIANT' } // classes 22/23/42/P0/XX, outro 23505, affectedRows ≠ 1
  | { type: 'UNKNOWN' }; // não é erro de persistência: propaga

const IDEMPOTENCY_CONSTRAINTS = new Set(['uq_tx_provider_key', 'uq_tx_provider_external']);

/**
 * Classes SQLSTATE determinísticas (ADR-010 §3, plano do G8 D2): repetir a mesma operação dá o mesmo erro,
 * então é bug ou dado impossível → FAILED. 22 dado, 23 integridade, 42 sintaxe/privilégio, P0 raise, XX interno.
 * Todo o resto (08 conexão, 25 estado da transação, 40 deadlock/serialização, 53 recursos, 55 lock,
 * 57 operador/timeout, 58 sistema, código novo) é transitório: o provedor pode reenviar (ADR-010 R1).
 */
const INVARIANT_CLASSES = new Set(['22', '23', '42', 'P0', 'XX']);

export function classifyPersistenceError(error: unknown): PersistenceErrorAction {
  if (error instanceof LockTimeoutError) return { type: 'LOCK_TIMEOUT' };
  if (error instanceof TransientError) return { type: 'TRANSIENT' };
  if (error instanceof InvariantViolationError) return { type: 'INVARIANT' };
  if (!(error instanceof DatabaseError)) return { type: 'UNKNOWN' };

  const { sqlState, constraint } = error;
  if (sqlState === '23505') {
    if (constraint !== undefined && IDEMPOTENCY_CONSTRAINTS.has(constraint)) return { type: 'RETRY_ONCE', constraint };
    if (constraint === 'uq_tx_single_reversal') return { type: 'ALREADY_REVERSED_RETRY' };
    if (constraint === 'uq_tx_single_settlement') return { type: 'ALREADY_SETTLED_RETRY' };
    return { type: 'INVARIANT' };
  }
  if (sqlState === '55P03') return { type: 'LOCK_TIMEOUT' };
  if (sqlState !== undefined && INVARIANT_CLASSES.has(sqlState.slice(0, 2))) return { type: 'INVARIANT' };
  return { type: 'TRANSIENT' }; // conexão, pool, sem SQLSTATE ou código desconhecido
}
