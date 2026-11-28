import type { MoneyProps } from '../../../shared/money';
import type { WagerTransaction } from '../domain/wager-transaction';

/** spec/03 WagerTransactionDto: todos os campos de negócio e de estado (sem o payloadHash). */
export interface WagerTransactionDto {
  transactionId: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: MoneyProps;
  referenceExternalTransactionId: string | null;
  referenceTransactionId: string | null;
  status: string;
  failureCode: string | null;
  balance: MoneyProps | null;
  attempts: number;
  nextAttemptAt: string | null;
  processedAt: string | null;
  createdAt: string;
}

export function toWagerTransactionDto(tx: WagerTransaction): WagerTransactionDto {
  return {
    transactionId: tx.id,
    providerId: tx.providerId,
    externalTransactionId: tx.externalTransactionId,
    idempotencyKey: tx.idempotencyKey,
    walletId: tx.walletId,
    playerId: tx.playerId,
    roundId: tx.roundId,
    gameId: tx.gameId,
    kind: tx.kind,
    money: tx.money.toJSON(),
    referenceExternalTransactionId: tx.referenceExternalTransactionId ?? null,
    referenceTransactionId: tx.referenceTransactionId ?? null,
    status: tx.status,
    failureCode: tx.failureCode ?? null,
    balance: tx.resultBalance?.toJSON() ?? null,
    attempts: tx.attempts,
    nextAttemptAt: tx.nextAttemptAt?.toISOString() ?? null,
    processedAt: tx.processedAt?.toISOString() ?? null,
    createdAt: tx.createdAt.toISOString(),
  };
}
