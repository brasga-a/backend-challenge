import type { WagerTransaction } from '../domain/wager-transaction';

export type IdempotencyDecision =
  | { type: 'NEW' }
  | { type: 'REPLAY'; tx: WagerTransaction }
  | { type: 'CONFLICT'; reason: string };

/**
 * Tabela da ADR-004 Decision 5, sob o lock da wallet. As duas chaves são buscadas separadamente:
 *
 * | byKey  | byExt              | resultado                                  |
 * |--------|--------------------|--------------------------------------------|
 * | —      | —                  | NEW                                        |
 * | A      | A (mesma linha)    | hash igual → REPLAY(A); diferente → CONFLICT |
 * | A      | B ≠ A              | CONFLICT                                   |
 * | A      | —                  | hash igual → REPLAY(A); diferente → CONFLICT |
 * | —      | B (key diferente)  | CONFLICT, mesmo com hash igual             |
 */
export function classifyIdempotency(
  byKey: WagerTransaction | undefined,
  byExt: WagerTransaction | undefined,
  payloadHash: string,
): IdempotencyDecision {
  if (!byKey && !byExt) return { type: 'NEW' };
  if (!byKey) {
    return { type: 'CONFLICT', reason: 'externalTransactionId já usado com outra Idempotency-Key' };
  }
  if (byExt && byExt.id !== byKey.id) {
    return { type: 'CONFLICT', reason: 'Idempotency-Key e externalTransactionId apontam para transações diferentes' };
  }
  if (!byKey.matchesPayload(payloadHash)) {
    return { type: 'CONFLICT', reason: 'Idempotency-Key já usada com payload diferente' };
  }
  return { type: 'REPLAY', tx: byKey };
}
