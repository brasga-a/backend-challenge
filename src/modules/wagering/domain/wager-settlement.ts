import { InvalidTransactionStateError } from '../../../shared/errors';
import type { IdGenerator } from '../../../shared/ports';
import type { IntegrationEvent } from '../../messaging/domain/integration-event';
import {
  WagerTransactionPendingReference,
  WagerTransactionProcessed,
  WagerTransactionRejected,
  WalletBalanceChanged,
} from '../../messaging/domain/events/wagering-events';
import { LedgerDirection, type WalletLedgerEntry } from '../../wallet/domain/ledger-entry';
import type { Wallet } from '../../wallet/domain/wallet';
import { FailureCode } from './failure-code';
import type { ReferenceRetryPolicy } from './reference-retry-policy';
import { type Decision, decide } from './wager-policy';
import { type WagerTransaction, WagerTransactionStatus } from './wager-transaction';

export interface SettlementInput {
  tx: WagerTransaction; // PENDING (novo) ou PENDING_REFERENCE (worker)
  wallet: Wallet; // travada (FOR UPDATE) pelo chamador
  reference: WagerTransaction | null;
  referenceAlreadyReversed: boolean;
  /** ADR-014. */
  referenceAlreadySettled?: boolean;
  now: Date;
  ids: IdGenerator;
  retryPolicy: ReferenceRetryPolicy;
  correlationId: string;
  causationId?: string | undefined;
}

export interface SettlementOutcome {
  decision: Decision['type'];
  /** Lançamento a persistir (somente quando o saldo mudou). */
  ledgerEntry: WalletLedgerEntry | undefined;
  /** Eventos a gravar na outbox, na mesma transação SQL. */
  events: IntegrationEvent<unknown>[];
  /** Houve alteração de estado a persistir na transação. */
  transactionChanged: boolean;
}

/**
 * Aplica a decisão da política sobre a transação e a wallet, mantendo saldo, ledger e eventos
 * consistentes entre si. Puro: não faz I/O. O chamador persiste tudo numa única transação SQL.
 */
export function settleWager(input: SettlementInput): SettlementOutcome {
  const { tx, wallet, now, ids } = input;
  if (tx.isTerminal()) {
    throw new InvalidTransactionStateError(`cannot settle terminal transaction ${tx.id}`);
  }

  const decision = decide(input);
  const ctx = () => ({
    eventId: ids.next(),
    correlationId: input.correlationId,
    causationId: input.causationId,
    occurredAt: now,
  });

  switch (decision.type) {
    case 'APPLY': {
      const movement = { transactionId: tx.id, ledgerEntryId: ids.next(), at: now };
      let entry: WalletLedgerEntry;
      if (decision.direction === LedgerDirection.Debit) {
        const result = wallet.debit(tx.money, movement);
        if (!result.ok) {
          // Não deveria ocorrer: a política já verificou saldo sob o mesmo lock.
          tx.reject(tx.isReversal() ? FailureCode.ReversalInsufficientFunds : FailureCode.InsufficientFunds, wallet.balance);
          return { decision: 'REJECT', ledgerEntry: undefined, events: [WagerTransactionRejected.from(tx, ctx())], transactionChanged: true };
        }
        entry = result.entry;
      } else {
        entry = wallet.credit(tx.money, movement);
      }
      tx.markProcessed(decision.referenceTransactionId, now, wallet.balance);
      return {
        decision: 'APPLY',
        ledgerEntry: entry,
        events: [WagerTransactionProcessed.from(tx, ctx()), WalletBalanceChanged.from(wallet, entry, ctx())],
        transactionChanged: true,
      };
    }

    case 'NO_BALANCE_EFFECT': {
      tx.markProcessed(decision.referenceTransactionId, now, wallet.balance);
      return {
        decision: 'NO_BALANCE_EFFECT',
        ledgerEntry: undefined,
        events: [WagerTransactionProcessed.from(tx, ctx())],
        transactionChanged: true,
      };
    }

    case 'REJECT': {
      tx.reject(decision.code, wallet.balance);
      return {
        decision: 'REJECT',
        ledgerEntry: undefined,
        events: [WagerTransactionRejected.from(tx, ctx())],
        transactionChanged: true,
      };
    }

    case 'WAIT_REFERENCE': {
      if (tx.status === WagerTransactionStatus.Pending) {
        tx.markPendingReference(now, input.retryPolicy);
        return {
          decision: 'WAIT_REFERENCE',
          ledgerEntry: undefined,
          events: [WagerTransactionPendingReference.from(tx, ctx())],
          transactionChanged: true,
        };
      }
      // Reprocessamento pelo worker: esgotou → REJECTED; senão agenda nova tentativa.
      if (input.retryPolicy.isExhausted(tx.attempts + 1, tx.createdAt, now)) {
        tx.reject(FailureCode.ReferenceNotFound, wallet.balance);
        return {
          decision: 'REJECT',
          ledgerEntry: undefined,
          events: [WagerTransactionRejected.from(tx, ctx())],
          transactionChanged: true,
        };
      }
      tx.scheduleReferenceRetry(now, input.retryPolicy);
      return { decision: 'WAIT_REFERENCE', ledgerEntry: undefined, events: [], transactionChanged: true };
    }
  }
}
