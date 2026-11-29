import { InvalidTransactionStateError, InvalidWagerTransactionError } from '../../../shared/errors';
import { Money } from '../../../shared/money';
import { LedgerDirection } from '../../wallet/domain/ledger-entry';
import { FailureCode } from './failure-code';
import { ReferenceRetryPolicy } from './reference-retry-policy';

export enum WagerTransactionKind {
  Opening = 'OPENING', // interno: crédito de abertura da wallet
  Bet = 'BET',
  Win = 'WIN',
  Loss = 'LOSS',
  Refund = 'REFUND',
  Rollback = 'ROLLBACK',
}

export enum WagerTransactionStatus {
  Pending = 'PENDING', // só em memória
  PendingReference = 'PENDING_REFERENCE',
  Processed = 'PROCESSED',
  Rejected = 'REJECTED',
  Failed = 'FAILED',
}

export const INTERNAL_PROVIDER_ID = 'internal';

const TERMINAL = new Set<WagerTransactionStatus>([
  WagerTransactionStatus.Processed,
  WagerTransactionStatus.Rejected,
  WagerTransactionStatus.Failed,
]);

/** Kinds que cada operação pode referenciar (README §7 regra 3; WIN/LOSS opcionalmente a BET). */
export const ALLOWED_REFERENCE_KINDS: Readonly<Record<WagerTransactionKind, readonly WagerTransactionKind[]>> = {
  [WagerTransactionKind.Opening]: [],
  [WagerTransactionKind.Bet]: [],
  [WagerTransactionKind.Win]: [WagerTransactionKind.Bet],
  [WagerTransactionKind.Loss]: [WagerTransactionKind.Bet],
  [WagerTransactionKind.Refund]: [WagerTransactionKind.Bet],
  [WagerTransactionKind.Rollback]: [WagerTransactionKind.Bet, WagerTransactionKind.Win, WagerTransactionKind.Refund],
};

export interface CreateWagerTransactionProps {
  id: string;
  providerId: string;
  externalTransactionId: string;
  idempotencyKey: string;
  payloadHash: string;
  walletId: string;
  playerId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: Money;
  referenceExternalTransactionId?: string | undefined;
  createdAt: Date;
}

export interface WagerTransactionState extends CreateWagerTransactionProps {
  status: WagerTransactionStatus;
  referenceTransactionId?: string | undefined;
  failureCode?: FailureCode | undefined;
  processedAt?: Date | undefined;
  resultBalance?: Money | undefined;
  attempts: number;
  nextAttemptAt?: Date | undefined;
}

/**
 * Transições válidas:
 *   PENDING           → PROCESSED | REJECTED | FAILED | PENDING_REFERENCE
 *   PENDING_REFERENCE → PROCESSED | REJECTED | FAILED | PENDING_REFERENCE (scheduleReferenceRetry)
 *   terminal          → (nenhuma) — InvalidTransactionStateError
 */
export class WagerTransaction {
  private constructor(
    public readonly id: string,
    public readonly providerId: string,
    public readonly externalTransactionId: string,
    public readonly idempotencyKey: string,
    public readonly payloadHash: string,
    public readonly walletId: string,
    public readonly playerId: string,
    public readonly roundId: string,
    public readonly gameId: string,
    public readonly kind: WagerTransactionKind,
    public readonly money: Money,
    /** id no provedor — não o id interno */
    public readonly referenceExternalTransactionId: string | undefined,
    public readonly createdAt: Date,
    private _status: WagerTransactionStatus,
    private _referenceTransactionId: string | undefined,
    private _failureCode: FailureCode | undefined,
    private _processedAt: Date | undefined,
    private _resultBalance: Money | undefined,
    private _attempts: number,
    private _nextAttemptAt: Date | undefined,
  ) {}

  /** Nasce em PENDING. Valida a exigência de referência por kind. OPENING não é aceito aqui. */
  static create(props: CreateWagerTransactionProps): WagerTransaction {
    if (props.kind === WagerTransactionKind.Opening) {
      throw new InvalidWagerTransactionError('KIND_NOT_ALLOWED', 'OPENING is internal and cannot be submitted');
    }
    if (props.providerId === INTERNAL_PROVIDER_ID) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', 'providerId "internal" is reserved');
    }
    return WagerTransaction.validated(props);
  }

  /** Transação interna de abertura de wallet (crédito inicial). */
  static createOpening(props: {
    id: string;
    walletId: string;
    playerId: string;
    money: Money;
    payloadHash: string;
    createdAt: Date;
  }): WagerTransaction {
    const key = `opening:${props.walletId}`;
    return WagerTransaction.validated({
      id: props.id,
      providerId: INTERNAL_PROVIDER_ID,
      externalTransactionId: key,
      idempotencyKey: key,
      payloadHash: props.payloadHash,
      walletId: props.walletId,
      playerId: props.playerId,
      roundId: 'opening',
      gameId: 'internal',
      kind: WagerTransactionKind.Opening,
      money: props.money,
      createdAt: props.createdAt,
    });
  }

  /** Reconstrução a partir da persistência — não revalida transições. */
  static rehydrate(state: WagerTransactionState): WagerTransaction {
    return new WagerTransaction(
      state.id,
      state.providerId,
      state.externalTransactionId,
      state.idempotencyKey,
      state.payloadHash,
      state.walletId,
      state.playerId,
      state.roundId,
      state.gameId,
      state.kind,
      state.money,
      state.referenceExternalTransactionId,
      new Date(state.createdAt.getTime()),
      state.status,
      state.referenceTransactionId,
      state.failureCode,
      state.processedAt ? new Date(state.processedAt.getTime()) : undefined,
      state.resultBalance,
      state.attempts,
      state.nextAttemptAt ? new Date(state.nextAttemptAt.getTime()) : undefined,
    );
  }

  private static validated(props: CreateWagerTransactionProps): WagerTransaction {
    const required: Array<[string, string]> = [
      ['id', props.id],
      ['providerId', props.providerId],
      ['externalTransactionId', props.externalTransactionId],
      ['idempotencyKey', props.idempotencyKey],
      ['payloadHash', props.payloadHash],
      ['walletId', props.walletId],
      ['playerId', props.playerId],
      ['roundId', props.roundId],
      ['gameId', props.gameId],
    ];
    for (const [field, value] of required) {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new InvalidWagerTransactionError('VALIDATION_ERROR', `${field} is required`);
      }
    }
    const ref = props.referenceExternalTransactionId;
    if (ref !== undefined && (typeof ref !== 'string' || ref.trim().length === 0)) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', 'referenceExternalTransactionId must be non-empty');
    }
    const requiresReference = props.kind === WagerTransactionKind.Refund || props.kind === WagerTransactionKind.Rollback;
    if (requiresReference && ref === undefined) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', `${props.kind} requires referenceExternalTransactionId`);
    }
    if (ALLOWED_REFERENCE_KINDS[props.kind].length === 0 && ref !== undefined) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', `${props.kind} must not reference another transaction`);
    }
    if (ref !== undefined && ref === props.externalTransactionId) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', 'a transaction cannot reference itself');
    }
    if (props.money.isNegative()) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', 'money must not be negative');
    }
    if (props.kind !== WagerTransactionKind.Loss && !props.money.isPositive()) {
      throw new InvalidWagerTransactionError('VALIDATION_ERROR', `${props.kind} requires a positive amount`);
    }
    return new WagerTransaction(
      props.id,
      props.providerId,
      props.externalTransactionId,
      props.idempotencyKey,
      props.payloadHash,
      props.walletId,
      props.playerId,
      props.roundId,
      props.gameId,
      props.kind,
      props.money,
      ref,
      new Date(props.createdAt.getTime()),
      WagerTransactionStatus.Pending,
      undefined,
      undefined,
      undefined,
      undefined,
      0,
      undefined,
    );
  }

  // ───────────────────────── getters

  get status(): WagerTransactionStatus {
    return this._status;
  }
  get referenceTransactionId(): string | undefined {
    return this._referenceTransactionId;
  }
  get failureCode(): FailureCode | undefined {
    return this._failureCode;
  }
  get processedAt(): Date | undefined {
    return this._processedAt ? new Date(this._processedAt.getTime()) : undefined;
  }
  /** Saldo da wallet observado no momento da decisão (devolvido em replays). */
  get resultBalance(): Money | undefined {
    return this._resultBalance;
  }
  get attempts(): number {
    return this._attempts;
  }
  get nextAttemptAt(): Date | undefined {
    return this._nextAttemptAt ? new Date(this._nextAttemptAt.getTime()) : undefined;
  }

  // ───────────────────────── transições

  markProcessed(referenceTransactionId: string | undefined, at: Date, resultBalance: Money): void {
    this.assertOpen('markProcessed');
    this._status = WagerTransactionStatus.Processed;
    this._referenceTransactionId = referenceTransactionId;
    this._processedAt = new Date(at.getTime());
    this._resultBalance = resultBalance;
    this._nextAttemptAt = undefined;
  }

  markPendingReference(now: Date, policy: ReferenceRetryPolicy): void {
    if (this._status !== WagerTransactionStatus.Pending) {
      throw new InvalidTransactionStateError(`markPendingReference requires PENDING, got ${this._status}`);
    }
    if (this.referenceExternalTransactionId === undefined) {
      throw new InvalidTransactionStateError('transaction has no reference to wait for');
    }
    this._status = WagerTransactionStatus.PendingReference;
    this._nextAttemptAt = policy.nextAttemptAt(this._attempts, now);
  }

  scheduleReferenceRetry(now: Date, policy: ReferenceRetryPolicy): void {
    if (this._status !== WagerTransactionStatus.PendingReference) {
      throw new InvalidTransactionStateError(`scheduleReferenceRetry requires PENDING_REFERENCE, got ${this._status}`);
    }
    this._attempts += 1;
    this._nextAttemptAt = policy.nextAttemptAt(this._attempts, now);
  }

  reject(code: FailureCode, resultBalance: Money | undefined): void {
    this.assertOpen('reject');
    if (code === FailureCode.InternalInvariantViolation) {
      throw new InvalidTransactionStateError('use fail() for infrastructure failures');
    }
    this._status = WagerTransactionStatus.Rejected;
    this._failureCode = code;
    this._resultBalance = resultBalance;
    this._nextAttemptAt = undefined;
  }

  fail(code: FailureCode): void {
    this.assertOpen('fail');
    this._status = WagerTransactionStatus.Failed;
    this._failureCode = code;
    this._nextAttemptAt = undefined;
  }

  // ───────────────────────── consultas de domínio

  isTerminal(): boolean {
    return TERMINAL.has(this._status);
  }

  affectsBalance(): boolean {
    return this.kind !== WagerTransactionKind.Loss;
  }

  requiresReference(): boolean {
    return this.kind === WagerTransactionKind.Refund || this.kind === WagerTransactionKind.Rollback;
  }

  isReversal(): boolean {
    return this.requiresReference();
  }

  hasReference(): boolean {
    return this.referenceExternalTransactionId !== undefined;
  }

  /** WIN/LOSS que referencia uma BET: o resultado da aposta (ADR-014: um só por BET). */
  isSettlement(): boolean {
    return (this.kind === WagerTransactionKind.Win || this.kind === WagerTransactionKind.Loss) && this.hasReference();
  }

  matchesPayload(payloadHash: string): boolean {
    return this.payloadHash === payloadHash;
  }

  /** Direção do lançamento que esta transação produz. ROLLBACK inverte a direção da referência. */
  ledgerDirectionFor(reference?: WagerTransaction): LedgerDirection {
    switch (this.kind) {
      case WagerTransactionKind.Bet:
        return LedgerDirection.Debit;
      case WagerTransactionKind.Opening:
      case WagerTransactionKind.Win:
      case WagerTransactionKind.Refund:
        return LedgerDirection.Credit;
      case WagerTransactionKind.Rollback: {
        if (!reference) {
          throw new InvalidTransactionStateError('ROLLBACK direction requires the referenced transaction');
        }
        const original = reference.ledgerDirectionFor();
        return original === LedgerDirection.Debit ? LedgerDirection.Credit : LedgerDirection.Debit;
      }
      case WagerTransactionKind.Loss:
        throw new InvalidTransactionStateError('LOSS does not affect balance');
    }
  }

  private assertOpen(operation: string): void {
    if (this.isTerminal()) {
      throw new InvalidTransactionStateError(`${operation}: transaction ${this.id} is terminal (${this._status})`);
    }
  }
}
