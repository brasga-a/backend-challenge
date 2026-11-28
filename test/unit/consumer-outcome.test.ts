import { describe, expect, test } from 'bun:test';
import {
  IdempotencyConflictError,
  InvariantViolationError,
  LockTimeoutError,
  RequestValidationError,
  TransientError,
  WalletNotFoundError,
} from '../../src/application/errors';
import { classifyConsumerOutcome, retryDelaySeconds, type ConsumerAttempt } from '../../src/modules/messaging/application/consumer-outcome';
import type { WagerResult } from '../../src/modules/wagering/application/wager-result';
import { WagerTransactionStatus } from '../../src/modules/wagering/domain/wager-transaction';
import { InvalidMoneyError, InvalidWagerTransactionError } from '../../src/shared/errors';

const result = (status: WagerTransactionStatus, idempotentReplay = false): ConsumerAttempt => ({
  kind: 'result',
  result: { transaction: { status, id: 't-1' }, idempotentReplay } as unknown as WagerResult,
});
const error = (e: unknown): ConsumerAttempt => ({ kind: 'error', error: e });
const classify = (a: ConsumerAttempt, receiveCount = 1) => classifyConsumerOutcome(a, receiveCount, 60);

describe('destino por caso (ADR-011 § Tabela de destino)', () => {
  test('PROCESSED, REJECTED, PENDING_REFERENCE e replay → ack', () => {
    expect(classify(result(WagerTransactionStatus.Processed))).toEqual({ type: 'ACK' });
    expect(classify(result(WagerTransactionStatus.Rejected))).toEqual({ type: 'ACK' });
    expect(classify(result(WagerTransactionStatus.PendingReference))).toEqual({ type: 'ACK' });
    expect(classify(result(WagerTransactionStatus.Processed, true))).toEqual({ type: 'ACK' });
  });

  test('WALLET_NOT_FOUND → ack (negócio terminal, ADR-004 Decision 7)', () => {
    expect(classify(error(new WalletNotFoundError('w')))).toEqual({ type: 'ACK_WALLET_NOT_FOUND' });
  });

  test('schema, money e OPENING → DLQ com o código', () => {
    expect(classify({ kind: 'invalid', code: 'VALIDATION_ERROR' })).toEqual({ type: 'DLQ', errorCode: 'VALIDATION_ERROR' });
    expect(classify({ kind: 'invalid', code: 'KIND_NOT_ALLOWED' })).toEqual({ type: 'DLQ', errorCode: 'KIND_NOT_ALLOWED' });
    expect(classify(error(new RequestValidationError('x', 'INVALID_MONEY')))).toEqual({ type: 'DLQ', errorCode: 'INVALID_MONEY' });
    expect(classify(error(new InvalidMoneyError('x')))).toEqual({ type: 'DLQ', errorCode: 'INVALID_MONEY' });
    expect(classify(error(new InvalidWagerTransactionError('VALIDATION_ERROR', 'x')))).toEqual({
      type: 'DLQ',
      errorCode: 'VALIDATION_ERROR',
    });
  });

  test('IdempotencyConflict → DLQ IDEMPOTENCY_CONFLICT', () => {
    expect(classify(error(new IdempotencyConflictError('x')))).toEqual({ type: 'DLQ', errorCode: 'IDEMPOTENCY_CONFLICT' });
  });

  test('FAILED → DLQ INTERNAL_INVARIANT_VIOLATION (reentregas viram replay de FAILED)', () => {
    expect(classify(result(WagerTransactionStatus.Failed))).toEqual({ type: 'DLQ', errorCode: 'INTERNAL_INVARIANT_VIOLATION' });
    expect(classify(result(WagerTransactionStatus.Failed, true))).toEqual({ type: 'DLQ', errorCode: 'INTERNAL_INVARIANT_VIOLATION' });
  });

  test('transitório e lock timeout → retry com backoff', () => {
    expect(classify(error(new LockTimeoutError()), 3)).toEqual({ type: 'RETRY', delaySeconds: 8, reason: 'LOCK_TIMEOUT' });
    expect(classify(error(new TransientError('pool')), 1)).toEqual({ type: 'RETRY', delaySeconds: 2, reason: 'TRANSIENT_UNAVAILABLE' });
  });

  test('erro não classificado → retry (plano do G4, D2), nunca DLQ nem ack', () => {
    expect(classify(error(new Error('bug')))).toMatchObject({ type: 'RETRY', reason: 'UNCLASSIFIED' });
    expect(classify(error('string jogada'))).toMatchObject({ type: 'RETRY' });
    // a gravação de FAILED também falhou: nada persistido, então tenta de novo
    expect(classify(error(new InvariantViolationError('x')))).toMatchObject({ type: 'RETRY' });
  });
});

describe('backoff de visibilidade: min(2^receiveCount, teto)', () => {
  test('2, 4, 8, 16, 32 e teto 60', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map((n) => retryDelaySeconds(n, 60))).toEqual([2, 4, 8, 16, 32, 60, 60]);
  });
  test('teto de teste (D3)', () => {
    expect([1, 2, 3].map((n) => retryDelaySeconds(n, 1))).toEqual([1, 1, 1]);
  });
  test('receiveCount inválido ou enorme não estoura', () => {
    expect(retryDelaySeconds(0, 60)).toBe(2);
    expect(retryDelaySeconds(10_000, 60)).toBe(60);
  });
});
