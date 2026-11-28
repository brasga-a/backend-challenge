import { describe, expect, test } from 'bun:test';
import { classifyIdempotency } from '../../src/modules/wagering/application/idempotency';
import { makeTx } from '../support/domain-fixtures';

/** ADR-004 Decision 5 (INV-I02): as 5 linhas da tabela, mais "hash diferente na mesma linha". */
describe('classifyIdempotency (ADR-004 Decision 5)', () => {
  const a = makeTx({ externalTransactionId: 'ext-a' });
  const b = makeTx({ externalTransactionId: 'ext-b' });

  test('1. nenhuma → NEW', () => {
    expect(classifyIdempotency(undefined, undefined, a.payloadHash)).toEqual({ type: 'NEW' });
  });

  test('2a. key e externalId casam com a mesma linha, hash igual → REPLAY', () => {
    const d = classifyIdempotency(a, a, a.payloadHash);
    expect(d.type).toBe('REPLAY');
    if (d.type === 'REPLAY') expect(d.tx).toBe(a);
  });

  test('2b. mesma linha, hash diferente → CONFLICT', () => {
    expect(classifyIdempotency(a, a, b.payloadHash).type).toBe('CONFLICT');
  });

  test('3. key casa com A, externalId casa com B ≠ A → CONFLICT (mesmo com hash de A)', () => {
    expect(classifyIdempotency(a, b, a.payloadHash).type).toBe('CONFLICT');
  });

  test('4a. só a key casa, hash igual → REPLAY', () => {
    const d = classifyIdempotency(a, undefined, a.payloadHash);
    expect(d.type).toBe('REPLAY');
    if (d.type === 'REPLAY') expect(d.tx).toBe(a);
  });

  test('4b. só a key casa, hash diferente → CONFLICT', () => {
    expect(classifyIdempotency(a, undefined, b.payloadHash).type).toBe('CONFLICT');
  });

  test('5. só o externalId casa (key diferente) → CONFLICT, mesmo com hash igual', () => {
    expect(classifyIdempotency(undefined, b, b.payloadHash).type).toBe('CONFLICT');
  });
});
