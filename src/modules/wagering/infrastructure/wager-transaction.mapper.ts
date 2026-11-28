import { Money } from '../../../shared/money';
import { FailureCode } from '../domain/failure-code';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../domain/wager-transaction';
import type { WagerTransactionRow } from './wager-transaction.rows';

const KINDS = new Set<string>(Object.values(WagerTransactionKind));
const STATUSES = new Set<string>(Object.values(WagerTransactionStatus));
const FAILURE_CODES = new Set<string>(Object.values(FailureCode));

function asKind(value: string): WagerTransactionKind {
  if (!KINDS.has(value)) throw new Error(`kind desconhecido no banco: ${value}`);
  return value as WagerTransactionKind;
}
function asStatus(value: string): WagerTransactionStatus {
  if (!STATUSES.has(value)) throw new Error(`status desconhecido no banco: ${value}`);
  return value as WagerTransactionStatus;
}
function asFailureCode(value: string | null): FailureCode | undefined {
  if (value === null) return undefined;
  if (!FAILURE_CODES.has(value)) throw new Error(`failure_code desconhecido no banco: ${value}`);
  return value as FailureCode;
}

export const WagerTransactionMapper = {
  toDomain(row: WagerTransactionRow): WagerTransaction {
    const currency = row.currency.trim();
    const resultCurrency = row.resultBalanceCurrency?.trim();
    return WagerTransaction.rehydrate({
      id: row.id,
      providerId: row.providerId,
      externalTransactionId: row.externalTransactionId,
      idempotencyKey: row.idempotencyKey,
      payloadHash: row.payloadHash,
      walletId: row.walletId,
      playerId: row.playerId,
      roundId: row.roundId,
      gameId: row.gameId,
      kind: asKind(row.kind),
      money: Money.fromStored(row.amount, currency),
      referenceExternalTransactionId: row.referenceExternalTransactionId ?? undefined,
      createdAt: row.createdAt,
      status: asStatus(row.status),
      referenceTransactionId: row.referenceTransactionId ?? undefined,
      failureCode: asFailureCode(row.failureCode),
      processedAt: row.processedAt ?? undefined,
      resultBalance:
        row.resultBalanceAmount !== null && resultCurrency !== undefined
          ? Money.fromStored(row.resultBalanceAmount, resultCurrency)
          : undefined,
      attempts: row.attempts,
      nextAttemptAt: row.nextAttemptAt ?? undefined,
    });
  },

  /** `PENDING` só existe em memória (spec/02): gravar uma transação PENDING é erro de programação. */
  toRow(tx: WagerTransaction): WagerTransactionRow {
    if (tx.status === WagerTransactionStatus.Pending) {
      throw new Error(`transação ${tx.id} em PENDING não pode ser persistida`);
    }
    const result = tx.resultBalance;
    return {
      id: tx.id,
      providerId: tx.providerId,
      externalTransactionId: tx.externalTransactionId,
      idempotencyKey: tx.idempotencyKey,
      payloadHash: tx.payloadHash,
      walletId: tx.walletId,
      playerId: tx.playerId,
      roundId: tx.roundId,
      gameId: tx.gameId,
      kind: tx.kind,
      amount: tx.money.toJSON().amount,
      currency: tx.money.currency,
      referenceExternalTransactionId: tx.referenceExternalTransactionId ?? null,
      referenceTransactionId: tx.referenceTransactionId ?? null,
      status: tx.status,
      failureCode: tx.failureCode ?? null,
      resultBalanceAmount: result ? result.toJSON().amount : null,
      resultBalanceCurrency: result ? result.currency : null,
      attempts: tx.attempts,
      nextAttemptAt: tx.nextAttemptAt ?? null,
      createdAt: tx.createdAt,
      processedAt: tx.processedAt ?? null,
    };
  },
};
