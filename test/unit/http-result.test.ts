import { describe, expect, test } from 'bun:test';
import { InvariantViolationError } from '../../src/application/errors';
import { toHttpResult } from '../../src/modules/wagering/application/wager-result';
import { FailureCode } from '../../src/modules/wagering/domain/failure-code';
import { WagerTransactionKind } from '../../src/modules/wagering/domain/wager-transaction';
import { brl, FAST_RETRY, makeTx, T0 } from '../support/domain-fixtures';

const processed = () => {
  const tx = makeTx();
  tx.markProcessed(undefined, T0, brl('975.00'));
  return tx;
};
const rejected = () => {
  const tx = makeTx({ currency: 'USD' });
  tx.reject(FailureCode.CurrencyMismatch, brl('1000.00')); // saldo na moeda da wallet
  return tx;
};
const pending = () => {
  const tx = makeTx({ kind: WagerTransactionKind.Refund, ref: 'bet-x' });
  tx.markPendingReference(T0, FAST_RETRY);
  return tx;
};
const failed = () => {
  const tx = makeTx();
  tx.fail(FailureCode.InternalInvariantViolation);
  return tx;
};

/** ADR-010 §2: status por estado persistido e replay. */
describe('toHttpResult (ADR-010 §2)', () => {
  test('PROCESSED nova → 201; replay → 200 com o saldo persistido', () => {
    const tx = processed();
    expect(toHttpResult({ transaction: tx, idempotentReplay: false })).toEqual({
      kind: 'result',
      status: 201,
      body: { transactionId: tx.id, status: 'PROCESSED', failureCode: null, balance: { amount: '975.00', currency: 'BRL' }, idempotentReplay: false },
    } as never);
    const replay = toHttpResult({ transaction: tx, idempotentReplay: true });
    expect(replay.status).toBe(200);
    if (replay.kind === 'result') {
      expect(replay.body.idempotentReplay).toBe(true);
      expect(replay.body.balance).toEqual({ amount: '975.00', currency: 'BRL' });
    }
  });

  test('REJECTED nova e replay → 422 com failureCode e saldo na moeda da wallet', () => {
    const tx = rejected();
    for (const idempotentReplay of [false, true]) {
      const r = toHttpResult({ transaction: tx, idempotentReplay });
      expect(r.status).toBe(422);
      if (r.kind !== 'result') throw new Error('esperava resultado');
      expect(r.body).toEqual({
        transactionId: tx.id,
        status: 'REJECTED',
        failureCode: 'CURRENCY_MISMATCH',
        balance: { amount: '1000.00', currency: 'BRL' },
        idempotentReplay,
      } as never);
    }
  });

  test('PENDING_REFERENCE nova e replay → 202 com balance null', () => {
    const tx = pending();
    for (const idempotentReplay of [false, true]) {
      const r = toHttpResult({ transaction: tx, idempotentReplay });
      expect(r.status).toBe(202);
      if (r.kind !== 'result') throw new Error('esperava resultado');
      expect(r.body.balance).toBeNull();
      expect(r.body.failureCode).toBeNull();
      expect(r.body.idempotentReplay).toBe(idempotentReplay);
    }
  });

  test('FAILED nova ou replay → 500 com transactionId e INTERNAL_INVARIANT_VIOLATION', () => {
    const tx = failed();
    for (const idempotentReplay of [false, true]) {
      expect(toHttpResult({ transaction: tx, idempotentReplay })).toEqual({
        kind: 'failed',
        status: 500,
        code: FailureCode.InternalInvariantViolation,
        transactionId: tx.id,
        idempotentReplay,
      });
    }
  });

  test('PENDING (só em memória) não tem resposta → InvariantViolationError', () => {
    expect(() => toHttpResult({ transaction: makeTx(), idempotentReplay: false })).toThrow(InvariantViolationError);
  });
});
