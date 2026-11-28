import { describe, expect, test } from 'bun:test';
import { InvalidTransactionStateError, InvalidWagerTransactionError } from '../../src/shared/errors';
import { Money } from '../../src/shared/money';
import { LedgerDirection } from '../../src/modules/wallet/domain/ledger-entry';
import { FailureCode } from '../../src/modules/wagering/domain/failure-code';
import {
  WagerTransaction,
  WagerTransactionKind as K,
  WagerTransactionStatus as S,
} from '../../src/modules/wagering/domain/wager-transaction';
import { brl, FAST_RETRY, makeTx, T0, WALLET, PLAYER } from '../support/domain-fixtures';

describe('WagerTransaction.create', () => {
  test('nasce PENDING', () => {
    const tx = makeTx();
    expect(tx.status).toBe(S.Pending);
    expect(tx.isTerminal()).toBe(false);
    expect(tx.attempts).toBe(0);
  });

  test('OPENING não pode ser submetido', () => {
    expect(() => makeTx({ kind: K.Opening })).toThrow(InvalidWagerTransactionError);
    try {
      makeTx({ kind: K.Opening });
    } catch (e) {
      expect((e as InvalidWagerTransactionError).code).toBe('KIND_NOT_ALLOWED');
    }
  });

  test('provider "internal" é reservado', () => {
    expect(() => makeTx({ providerId: 'internal' })).toThrow(InvalidWagerTransactionError);
  });

  test.each([K.Refund, K.Rollback])('%s exige referência', (kind) => {
    expect(() => makeTx({ kind })).toThrow(InvalidWagerTransactionError);
    expect(makeTx({ kind, ref: 'bet-1' }).requiresReference()).toBe(true);
  });

  test('BET não pode ter referência', () => {
    expect(() => makeTx({ kind: K.Bet, ref: 'x' })).toThrow(InvalidWagerTransactionError);
  });

  test('WIN/LOSS podem ter referência opcional', () => {
    expect(makeTx({ kind: K.Win }).hasReference()).toBe(false);
    expect(makeTx({ kind: K.Win, ref: 'bet' }).hasReference()).toBe(true);
    expect(makeTx({ kind: K.Loss, ref: 'bet', amount: '0.00' }).hasReference()).toBe(true);
  });

  test('não pode referenciar a si mesma', () => {
    expect(() => makeTx({ kind: K.Refund, externalTransactionId: 'same', ref: 'same' })).toThrow(
      InvalidWagerTransactionError,
    );
  });

  test('valor zero só para LOSS', () => {
    expect(() => makeTx({ kind: K.Bet, amount: '0.00' })).toThrow(InvalidWagerTransactionError);
    expect(makeTx({ kind: K.Loss, amount: '0.00' }).affectsBalance()).toBe(false);
  });

  test('campos obrigatórios', () => {
    expect(() =>
      WagerTransaction.create({
        id: 'x',
        providerId: 'p',
        externalTransactionId: '',
        idempotencyKey: 'k',
        payloadHash: 'h',
        walletId: WALLET,
        playerId: PLAYER,
        roundId: 'r',
        gameId: 'g',
        kind: K.Bet,
        money: brl('1.00'),
        createdAt: T0,
      }),
    ).toThrow(InvalidWagerTransactionError);
  });

  test('createOpening usa provider interno', () => {
    const tx = WagerTransaction.createOpening({
      id: 'o',
      walletId: WALLET,
      playerId: PLAYER,
      money: brl('10.00'),
      payloadHash: 'h',
      createdAt: T0,
    });
    expect(tx.kind).toBe(K.Opening);
    expect(tx.providerId).toBe('internal');
    expect(tx.idempotencyKey).toBe(`opening:${WALLET}`);
    expect(tx.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });

  test('matchesPayload', () => {
    const tx = makeTx();
    expect(tx.matchesPayload(tx.payloadHash)).toBe(true);
    expect(tx.matchesPayload('outro')).toBe(false);
  });
});

describe('WagerTransaction — máquina de estados', () => {
  const terminals: Array<[string, (tx: WagerTransaction) => void]> = [
    ['PROCESSED', (tx) => tx.markProcessed(undefined, T0, brl('1.00'))],
    ['REJECTED', (tx) => tx.reject(FailureCode.InsufficientFunds, brl('1.00'))],
    ['FAILED', (tx) => tx.fail(FailureCode.InternalInvariantViolation)],
  ];
  const transitions: Array<[string, (tx: WagerTransaction) => void]> = [
    ['markProcessed', (tx) => tx.markProcessed(undefined, T0, brl('1.00'))],
    ['reject', (tx) => tx.reject(FailureCode.InsufficientFunds, undefined)],
    ['fail', (tx) => tx.fail(FailureCode.InternalInvariantViolation)],
    ['markPendingReference', (tx) => tx.markPendingReference(T0, FAST_RETRY)],
    ['scheduleReferenceRetry', (tx) => tx.scheduleReferenceRetry(T0, FAST_RETRY)],
  ];

  for (const [terminal, toTerminal] of terminals) {
    for (const [name, transition] of transitions) {
      test(`${terminal} é terminal: ${name} lança InvalidTransactionStateError`, () => {
        const tx = makeTx({ kind: K.Refund, ref: 'bet' });
        toTerminal(tx);
        expect(tx.isTerminal()).toBe(true);
        expect(() => transition(tx)).toThrow(InvalidTransactionStateError);
      });
    }
  }

  test('PENDING → PENDING_REFERENCE → retry → PROCESSED', () => {
    const tx = makeTx({ kind: K.Refund, ref: 'bet' });
    tx.markPendingReference(T0, FAST_RETRY);
    expect(tx.status).toBe(S.PendingReference);
    expect(tx.nextAttemptAt?.getTime()).toBe(T0.getTime() + 10);
    tx.scheduleReferenceRetry(T0, FAST_RETRY);
    expect(tx.attempts).toBe(1);
    expect(tx.nextAttemptAt?.getTime()).toBe(T0.getTime() + 20);
    tx.markProcessed('bet-id', T0, brl('10.00'));
    expect(tx.status).toBe(S.Processed);
    expect(tx.referenceTransactionId).toBe('bet-id');
    expect(tx.nextAttemptAt).toBeUndefined();
  });

  test('markPendingReference exige referência e estado PENDING', () => {
    expect(() => makeTx().markPendingReference(T0, FAST_RETRY)).toThrow(InvalidTransactionStateError);
    const tx = makeTx({ kind: K.Refund, ref: 'b' });
    tx.markPendingReference(T0, FAST_RETRY);
    expect(() => tx.markPendingReference(T0, FAST_RETRY)).toThrow(InvalidTransactionStateError);
  });

  test('scheduleReferenceRetry só a partir de PENDING_REFERENCE', () => {
    expect(() => makeTx().scheduleReferenceRetry(T0, FAST_RETRY)).toThrow(InvalidTransactionStateError);
  });

  test('reject não aceita código de infraestrutura', () => {
    expect(() => makeTx().reject(FailureCode.InternalInvariantViolation, undefined)).toThrow(InvalidTransactionStateError);
  });

  test('rehydrate não revalida (estado terminal persistido)', () => {
    const tx = makeTx();
    const r = WagerTransaction.rehydrate({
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
      money: tx.money,
      createdAt: T0,
      status: S.Rejected,
      failureCode: FailureCode.InsufficientFunds,
      resultBalance: brl('20.00'),
      attempts: 0,
    });
    expect(r.status).toBe(S.Rejected);
    expect(r.resultBalance?.toString()).toBe('20.00');
  });
});

describe('ledgerDirectionFor', () => {
  const bet = makeTx({ kind: K.Bet, externalTransactionId: 'b' });
  const win = makeTx({ kind: K.Win, externalTransactionId: 'w' });
  const refund = makeTx({ kind: K.Refund, externalTransactionId: 'r', ref: 'b' });

  test('BET debita; WIN e REFUND creditam', () => {
    expect(bet.ledgerDirectionFor()).toBe(LedgerDirection.Debit);
    expect(win.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
    expect(refund.ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });

  test('ROLLBACK inverte a referência', () => {
    const rb = makeTx({ kind: K.Rollback, ref: 'x' });
    expect(rb.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit);
    expect(rb.ledgerDirectionFor(win)).toBe(LedgerDirection.Debit);
    expect(rb.ledgerDirectionFor(refund)).toBe(LedgerDirection.Debit);
    expect(() => rb.ledgerDirectionFor()).toThrow(InvalidTransactionStateError);
  });

  test('LOSS não afeta saldo', () => {
    expect(() => makeTx({ kind: K.Loss }).ledgerDirectionFor()).toThrow(InvalidTransactionStateError);
  });

  test('moeda preservada', () => {
    expect(makeTx({ currency: 'USD' }).money.equals(Money.from({ amount: '25.00', currency: 'USD' }))).toBe(true);
  });
});
