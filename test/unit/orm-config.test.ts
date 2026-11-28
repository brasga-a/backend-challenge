import { describe, expect, test } from 'bun:test';
import { createOrmConfig } from '../../src/database/mikro-orm.config';
import { findMikroOrmOverrides } from '../../src/config/env.schema';

// Teste T4 (parte sem banco) da análise da revisão do G1.
describe('config do ORM', () => {
  test('allowGlobalContext é false explícito (ADR-002 R1)', () => {
    expect(createOrmConfig('postgres://u:p@localhost:55432/wagering_test').allowGlobalContext).toBe(false);
  });

  test('o boot detecta variáveis MIKRO_ORM_* (que sobrescreveriam a config)', () => {
    expect(findMikroOrmOverrides({ MIKRO_ORM_ALLOW_GLOBAL_CONTEXT: 'true', PORT: '1', MIKRO_ORM_CLIENT_URL: 'x' })).toEqual([
      'MIKRO_ORM_ALLOW_GLOBAL_CONTEXT',
      'MIKRO_ORM_CLIENT_URL',
    ]);
    expect(findMikroOrmOverrides({ PORT: '1' })).toEqual([]);
  });
});
