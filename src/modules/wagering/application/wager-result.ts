import { InvariantViolationError } from '../../../application/errors';
import type { MoneyProps } from '../../../shared/money';
import { FailureCode } from '../domain/failure-code';
import { type WagerTransaction, WagerTransactionStatus } from '../domain/wager-transaction';

/** Saída do ProcessWagerTransactionUseCase (design/01): a transação persistida e se foi replay. */
export interface WagerResult {
  transaction: WagerTransaction;
  idempotentReplay: boolean;
}

/** Corpo de sucesso/rejeição de `POST /wagering/transactions` (spec/03). */
export interface WagerResultBody {
  transactionId: string;
  status: WagerTransactionStatus.Processed | WagerTransactionStatus.Rejected | WagerTransactionStatus.PendingReference;
  failureCode: FailureCode | null;
  balance: MoneyProps | null;
  idempotentReplay: boolean;
}

export type WagerHttpResult =
  | { kind: 'result'; status: 200 | 201 | 202 | 422; body: WagerResultBody }
  /** FAILED: envelope de erro + transactionId (ADR-010 §3). */
  | {
      kind: 'failed';
      status: 500;
      code: FailureCode.InternalInvariantViolation;
      transactionId: string;
      idempotentReplay: boolean;
    };

/**
 * ADR-010 §2: status HTTP por estado persistido. `balance` é sempre o persistido em `result_balance_*`
 * (na moeda da wallet), nunca o saldo atual; `null` em PENDING_REFERENCE.
 */
export function toHttpResult({ transaction: tx, idempotentReplay }: WagerResult): WagerHttpResult {
  const balance = tx.resultBalance?.toJSON() ?? null;
  switch (tx.status) {
    case WagerTransactionStatus.Processed:
      return {
        kind: 'result',
        status: idempotentReplay ? 200 : 201,
        body: { transactionId: tx.id, status: tx.status, failureCode: null, balance, idempotentReplay },
      };
    case WagerTransactionStatus.Rejected:
      return {
        kind: 'result',
        status: 422,
        body: { transactionId: tx.id, status: tx.status, failureCode: tx.failureCode ?? null, balance, idempotentReplay },
      };
    case WagerTransactionStatus.PendingReference:
      return {
        kind: 'result',
        status: 202,
        body: { transactionId: tx.id, status: tx.status, failureCode: null, balance: null, idempotentReplay },
      };
    case WagerTransactionStatus.Failed:
      return {
        kind: 'failed',
        status: 500,
        code: FailureCode.InternalInvariantViolation,
        transactionId: tx.id,
        idempotentReplay,
      };
    case WagerTransactionStatus.Pending:
      // PENDING nunca é persistido (o mapper o rejeita): chegar aqui é bug.
      throw new InvariantViolationError(`transação ${tx.id} em PENDING não tem resposta HTTP`);
  }
}
