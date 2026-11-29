import { LedgerDirection } from '../../wallet/domain/ledger-entry';
import type { Wallet } from '../../wallet/domain/wallet';
import { FailureCode } from './failure-code';
import {
  ALLOWED_REFERENCE_KINDS,
  type WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from './wager-transaction';

export interface PolicyInput {
  tx: WagerTransaction;
  wallet: Wallet;
  /**
   * Transação referenciada resolvida por (providerId, referenceExternalTransactionId).
   * `null` = referência informada mas não encontrada. Ignorado quando tx não tem referência.
   */
  reference: WagerTransaction | null;
  /** Já existe reversão PROCESSED para a referência (consultado sob o lock da wallet). */
  referenceAlreadyReversed: boolean;
  /**
   * Já existe WIN/LOSS PROCESSED para a referência (consultado sob o lock da wallet). Para WIN/LOSS: qualquer um
   * (ADR-014). Para REFUND/ROLLBACK de BET: só o resultado ainda não desfeito por ROLLBACK (ADR-007 R1).
   */
  referenceAlreadySettled?: boolean;
}

export type Decision =
  | { type: 'APPLY'; direction: LedgerDirection; referenceTransactionId: string | undefined }
  | { type: 'NO_BALANCE_EFFECT'; referenceTransactionId: string | undefined }
  | { type: 'REJECT'; code: FailureCode }
  | { type: 'WAIT_REFERENCE' };

/**
 * Regras de negócio puras (README §7). Ordem de verificação:
 * wallet/player → moeda → referência (existência → mesmo contexto → kind → status → valor → já revertida →
 * já liquidada) → saldo → teto do saldo.
 */
export function decide(input: PolicyInput): Decision {
  const { tx, wallet } = input;

  if (tx.kind === WagerTransactionKind.Opening) {
    throw new Error('OPENING is not decided by WagerPolicy');
  }
  if (tx.walletId !== wallet.id || tx.playerId !== wallet.playerId) {
    return reject(FailureCode.PlayerWalletMismatch);
  }
  if (!tx.money.hasCurrency(wallet.currency)) {
    return reject(FailureCode.CurrencyMismatch);
  }

  let reference: WagerTransaction | undefined;
  if (tx.hasReference()) {
    const check = checkReference(input);
    if (check.type !== 'OK') return check;
    reference = check.reference;
  }

  if (tx.kind === WagerTransactionKind.Loss) {
    return { type: 'NO_BALANCE_EFFECT', referenceTransactionId: reference?.id };
  }

  const direction = tx.ledgerDirectionFor(reference);
  if (direction === LedgerDirection.Debit && !wallet.canDebit(tx.money)) {
    return reject(tx.isReversal() ? FailureCode.ReversalInsufficientFunds : FailureCode.InsufficientFunds);
  }
  if (direction === LedgerDirection.Credit && !wallet.canCredit(tx.money)) {
    return reject(FailureCode.BalanceLimitExceeded);
  }
  return { type: 'APPLY', direction, referenceTransactionId: reference?.id };
}

type ReferenceCheck = { type: 'OK'; reference: WagerTransaction } | Exclude<Decision, { type: 'APPLY' | 'NO_BALANCE_EFFECT' }>;

function checkReference({ tx, reference, referenceAlreadyReversed, referenceAlreadySettled }: PolicyInput): ReferenceCheck {
  if (reference === null) {
    return { type: 'WAIT_REFERENCE' };
  }
  const sameContext =
    reference.providerId === tx.providerId &&
    reference.playerId === tx.playerId &&
    reference.walletId === tx.walletId &&
    reference.money.currency === tx.money.currency &&
    reference.roundId === tx.roundId;
  if (!sameContext) {
    return reject(FailureCode.ReferenceMismatch);
  }
  if (!ALLOWED_REFERENCE_KINDS[tx.kind].includes(reference.kind)) {
    return reject(FailureCode.ReferenceKindNotAllowed);
  }
  if (reference.status === WagerTransactionStatus.PendingReference || reference.status === WagerTransactionStatus.Pending) {
    return { type: 'WAIT_REFERENCE' };
  }
  if (reference.status !== WagerTransactionStatus.Processed) {
    return reject(FailureCode.ReferenceNotProcessed);
  }
  if (tx.isReversal()) {
    if (!tx.money.equals(reference.money)) {
      return reject(FailureCode.AmountMismatch);
    }
    if (referenceAlreadyReversed) {
      return reject(FailureCode.AlreadyReversed);
    }
    // ADR-007 R1: BET com resultado não volta por REFUND/ROLLBACK; o provedor desfaz o WIN antes (ROLLBACK do WIN)
    if (reference.kind === WagerTransactionKind.Bet && referenceAlreadySettled === true) {
      return reject(FailureCode.ReferenceAlreadySettled);
    }
  }
  if (tx.isSettlement()) {
    // ADR-014: um resultado por BET; BET já devolvida não ganha resultado depois
    if (referenceAlreadyReversed) {
      return reject(FailureCode.AlreadyReversed);
    }
    if (referenceAlreadySettled === true) {
      return reject(FailureCode.ReferenceAlreadySettled);
    }
  }
  return { type: 'OK', reference };
}

function reject(code: FailureCode): { type: 'REJECT'; code: FailureCode } {
  return { type: 'REJECT', code };
}
