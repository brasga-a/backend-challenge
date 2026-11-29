import { DriverException } from '@mikro-orm/postgresql';
import { describe, expect, test } from 'bun:test';
import {
  DatabaseError,
  InvariantViolationError,
  LockTimeoutError,
  TransientError,
} from '../../src/application/errors';
import { classifyPersistenceError } from '../../src/application/persistence-error';
import { normalizeDatabaseError } from '../../src/database/transaction-runner';

// Tabela de design/01 § Erros de saída do transactional (ADR-004 Decision 6, ADR-007, ADR-010).
const db = (code: string | undefined, constraint?: string) => new DatabaseError(code, constraint, new Error('x'));

describe('classifyPersistenceError', () => {
  test.each([
    ['23505 uq_tx_provider_key', db('23505', 'uq_tx_provider_key'), { type: 'RETRY_ONCE', constraint: 'uq_tx_provider_key' }],
    ['23505 uq_tx_provider_external', db('23505', 'uq_tx_provider_external'), { type: 'RETRY_ONCE', constraint: 'uq_tx_provider_external' }],
    ['23505 uq_tx_single_reversal', db('23505', 'uq_tx_single_reversal'), { type: 'ALREADY_REVERSED_RETRY' }],
    ['23505 uq_tx_single_settlement (ADR-014)', db('23505', 'uq_tx_single_settlement'), { type: 'ALREADY_SETTLED_RETRY' }],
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
    // G8 (revisão B G1/B2, conformidade D-01): só o determinístico é terminal
    ['40P01 deadlock', db('40P01'), { type: 'TRANSIENT' }],
    ['40001 serialization', db('40001'), { type: 'TRANSIENT' }],
    ['25P02 transação abortada', db('25P02'), { type: 'TRANSIENT' }],
    ['58030 I/O', db('58030'), { type: 'TRANSIENT' }],
    ['código desconhecido', db('ZZ999'), { type: 'TRANSIENT' }],
    ['22003 numeric overflow', db('22003'), { type: 'INVARIANT' }],
    ['22P02 texto inválido', db('22P02'), { type: 'INVARIANT' }],
    ['23503 FK', db('23503'), { type: 'INVARIANT' }],
    ['23502 NOT NULL', db('23502'), { type: 'INVARIANT' }],
    ['42P01 tabela inexistente', db('42P01'), { type: 'INVARIANT' }],
    ['XX000 interno', db('XX000'), { type: 'INVARIANT' }],
  ])('%s', (_label, error, expected) => {
    expect(classifyPersistenceError(error)).toEqual(expected as ReturnType<typeof classifyPersistenceError>);
  });
});

describe('normalizeDatabaseError (G8, D1)', () => {
  const driver = (message: string, code?: string) =>
    new DriverException(Object.assign(new Error(message), code === undefined ? {} : { code }));

  test.each([
    ['ECONNRESET', driver('read ECONNRESET', 'ECONNRESET')],
    ['ETIMEDOUT', driver('connect ETIMEDOUT', 'ETIMEDOUT')],
    ['EPIPE', driver('write EPIPE', 'EPIPE')],
    ['sem code', driver('Connection terminated unexpectedly')],
  ])('%s → TRANSIENT, sem a mensagem do driver', (_label, error) => {
    const normalized = normalizeDatabaseError(error);
    expect(classifyPersistenceError(normalized).type).toBe('TRANSIENT');
    expect(normalized instanceof Error && normalized.message.includes('ECONN')).toBe(false);
  });

  test('SQLSTATE de verdade continua DatabaseError', () => {
    const normalized = normalizeDatabaseError(driver('check violation', '23514'));
    expect(normalized).toBeInstanceOf(DatabaseError);
    expect((normalized as DatabaseError).sqlState).toBe('23514');
  });
});
