import { z } from 'zod';
import { moneySchema } from '../../../http/validation';
import { WagerTransactionKind } from '../domain/wager-transaction';

/** Kinds aceitos nas duas portas de entrada; OPENING é interno (INV-S04) e tem código próprio. */
export const SUBMITTABLE_KINDS = [
  WagerTransactionKind.Bet,
  WagerTransactionKind.Win,
  WagerTransactionKind.Loss,
  WagerTransactionKind.Refund,
  WagerTransactionKind.Rollback,
] as const;

const text = (max: number) => z.string().min(1).max(max);

/**
 * Campos de negócio de uma aposta (spec/03 POST /wagering/transactions), compartilhados pelo HTTP e pela fila
 * (plano do G4, D4). `money` chega como objeto estrito e é parseado por `Money.from` (nunca `number`, INV-F01).
 */
export const wagerRequestShape = {
  providerId: text(100),
  externalTransactionId: text(200),
  playerId: z.uuid(),
  walletId: z.uuid(),
  roundId: text(200),
  gameId: text(200),
  kind: z.enum(SUBMITTABLE_KINDS),
  money: moneySchema,
  referenceExternalTransactionId: text(200).optional(),
};

export const wagerRequestSchema = z.strictObject(wagerRequestShape);

/** `Idempotency-Key`: 1 a 200 caracteres (spec/03). */
export const idempotencyKeySchema = text(200);
