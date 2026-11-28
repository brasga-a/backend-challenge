import { describe, expect, test } from 'bun:test';
import {
  DatabaseError,
  InvariantViolationError,
  LockTimeoutError,
  TransientError,
} from '../../src/application/errors';
import { classifyPersistenceError } from '../../src/application/persistence-error';

// Tabela de design/01 § Erros de saída do transactional (ADR-004 Decision 6, ADR-007, ADR-010).
const db = (code: string | undefined, constraint?: string) => new DatabaseError(code, constraint, new Error('x'));

describe('classifyPersistenceError', () => {
  test.each([
    ['23505 uq_tx_provider_key', db('23505', 'uq_tx_provider_key'), { type: 'RETRY_ONCE', constraint: 'uq_tx_provider_key' }],
    ['23505 uq_tx_provider_external', db('23505', 'uq_tx_provider_external'), { type: 'RETRY_ONCE', constraint: 'uq_tx_provider_external' }],
    ['23505 uq_tx_single_reversal', db('23505', 'uq_tx_single_reversal'), { type: 'ALREADY_REVERSED_RETRY' }],
    ['23505 em outra constraint', db('23505', 'uq_ledger_wallet_version'), { type: 'INVARIANT' }],
    ['23505 sem constraint', db('23505'), { type: 'INVARIANT' }],
    ['55P03 lock timeout', db('55P03'), { type: 'LOCK_TIMEOUT' }],
    ['57014 statement timeout', db('57014'), { type: 'TRANSIENT' }],
    ['08006 conexão', db('08006'), { type: 'TRANSIENT' }],
    ['sem SQLSTATE (driver/pool)', db(undefined), { type: 'TRANSIENT' }],
    ['23514 CHECK/trigger', db('23514', 'ck_ledger_arithmetic'), { type: 'INVARIANT' }],
    ['P0001 raise', db('P0001'), { type: 'INVARIANT' }],
    ['42501 append-only', db('42501'), { type: 'INVARIANT' }],
    ['LockTimeoutError', new LockTimeoutError(), { type: 'LOCK_TIMEOUT' }],
    ['TransientError', new TransientError('x'), { type: 'TRANSIENT' }],
    ['InvariantViolationError (affectedRows ≠ 1)', new InvariantViolationError('x'), { type: 'INVARIANT' }],
    ['erro qualquer', new Error('bug'), { type: 'UNKNOWN' }],
  ])('%s', (_label, error, expected) => {
    expect(classifyPersistenceError(error)).toEqual(expected as ReturnType<typeof classifyPersistenceError>);
  });
});
