import { canonicalHash } from '../../../shared/canonical-json';
import type { MoneyProps } from '../../../shared/money';

/**
 * Subconjunto de campos de negócio que entra no payloadHash (ADR-004).
 * Header Idempotency-Key, messageId, occurredAt e metadados de transporte NÃO entram.
 */
export interface WagerBusinessPayload {
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: MoneyProps;
  referenceExternalTransactionId?: string | undefined;
}

/**
 * sha256 hex do JSON canônico (chaves ordenadas, sem espaços, `undefined` omitido).
 * Exemplo: {"externalTransactionId":"tx-1","gameId":"g",...,"walletId":"w"}
 */
export function computeWagerPayloadHash(payload: WagerBusinessPayload): string {
  const business: WagerBusinessPayload = {
    providerId: payload.providerId,
    externalTransactionId: payload.externalTransactionId,
    playerId: payload.playerId,
    walletId: payload.walletId,
    roundId: payload.roundId,
    gameId: payload.gameId,
    kind: payload.kind,
    money: { amount: payload.money.amount, currency: payload.money.currency },
    referenceExternalTransactionId: payload.referenceExternalTransactionId,
  };
  return canonicalHash(business);
}
