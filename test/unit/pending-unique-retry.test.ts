// G8 F9 (conformidade D-04): 23505 em uq_tx_single_reversal/settlement no worker reexecuta na hora e conta a
// métrica, em vez de esperar o lease de 30 s. Runner falso (só em test/unit).
import { expect, test } from 'bun:test';
import { DatabaseError } from '../../src/application/errors';
import type { Repositories, TransactionRunner } from '../../src/application/ports';
import { ResolvePendingReferenceUseCase } from '../../src/modules/wagering/application/resolve-pending-reference.use-case';
import { FAST_RETRY, SequentialIds, T0 } from '../support/domain-fixtures';

function runnerFailingOnce(constraint: string): { runner: TransactionRunner; calls: () => number } {
  let calls = 0;
  const runner: TransactionRunner = {
    financial: async <T>(_work: (repos: Repositories) => Promise<T>): Promise<T> => {
      calls++;
      if (calls === 1) throw new DatabaseError('23505', constraint, new Error('duplicate key'));
      // 2ª tentativa: a pendência já não está pendente (a checagem de domínio decidiu)
      return { type: 'SKIPPED', transactionId: 'p1', reason: 'NOT_PENDING' } as T;
    },
    transaction: async () => {
      throw new Error('não usado');
    },
    read: async () => {
      throw new Error('não usado');
    },
  };
  return { runner, calls: () => calls };
}

test.each([
  ['uq_tx_single_reversal', 'reversal'],
  ['uq_tx_single_settlement', 'settlement'],
])('23505 em %s: reexecuta uma vez na hora e conta a violação', async (constraint, kind) => {
  const { runner, calls } = runnerFailingOnce(constraint);
  const seen: string[] = [];
  const useCase = new ResolvePendingReferenceUseCase(runner, new SequentialIds('x'), { now: () => T0 }, FAST_RETRY, {
    reversalUniqueViolation: () => seen.push('reversal'),
    settlementUniqueViolation: () => seen.push('settlement'),
  });
  const resolution = await useCase.resolve({ id: 'p1', walletId: 'w1', lease: T0 });
  expect(calls()).toBe(2);
  expect(seen).toEqual([kind]);
  expect(resolution.type).toBe('SKIPPED');
});
