import { canonicalHash } from '../../../shared/canonical-json';
import type { WagerBusinessPayload } from '../../wagering/domain/wager-payload';

/**
 * Hash de envelope da inbox (ADR-004 Decision 1): `sha256_hex(canonicalJson({ idempotencyKey, ...campos de negócio }))`.
 * Difere do `payloadHash` da transação porque inclui a `idempotencyKey`: o mesmo `messageId` com outra key também
 * é conflito. Os campos de negócio são os mesmos (e na mesma forma) de `computeWagerPayloadHash`.
 */
export function computeEnvelopeHash(idempotencyKey: string, payload: WagerBusinessPayload): string {
  return canonicalHash({
    idempotencyKey,
    providerId: payload.providerId,
    externalTransactionId: payload.externalTransactionId,
    playerId: payload.playerId,
    walletId: payload.walletId,
    roundId: payload.roundId,
    gameId: payload.gameId,
    kind: payload.kind,
    money: { amount: payload.money.amount, currency: payload.money.currency },
    referenceExternalTransactionId: payload.referenceExternalTransactionId,
  });
}
