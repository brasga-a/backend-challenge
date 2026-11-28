import { describe, expect, test } from 'bun:test';
import {
  assertEffectiveTestDatabase,
  assertNoMikroOrmEnvOverrides,
  assertTestDatabaseUrl,
  assertTestSqsEndpoint,
  TestEnvGuardError,
} from '../../scripts/lib/test-env-guard';

// Teste T1 da análise da revisão do G1: o `includes(':55432/wagering_test')` antigo aceitava
// host remoto e nome com sufixo; a guarda nova exige a URL completa.
describe('assertTestDatabaseUrl', () => {
  test.each([
    'postgres://wagering:wagering@localhost:55432/wagering_test',
    'postgresql://wagering:wagering@127.0.0.1:55432/wagering_test',
  ])('aceita %s', (url) => {
    expect(assertTestDatabaseUrl(url).pathname).toBe('/wagering_test');
  });

  test.each([
    ['banco de dev', 'postgres://wagering:segredo@localhost:5432/wagering'],
    ['host remoto', 'postgres://wagering:segredo@db.remoto:55432/wagering_test'],
    ['nome com sufixo', 'postgres://wagering:segredo@localhost:55432/wagering_test_prod'],
    ['porta errada', 'postgres://wagering:segredo@localhost:555432/wagering_test'],
    ['outro protocolo', 'mysql://wagering:segredo@localhost:55432/wagering_test'],
    ['ausente', undefined],
    ['vazia', '  '],
    ['não é URL', 'não é url'],
  ])('rejeita %s, sem vazar a senha', (_label, url) => {
    let error: unknown;
    try {
      assertTestDatabaseUrl(url);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TestEnvGuardError);
    expect((error as Error).message).toContain('abortado');
    expect((error as Error).message).not.toContain('segredo');
  });
});

describe('assertTestSqsEndpoint', () => {
  test('aceita o LocalStack de testes', () => {
    expect(assertTestSqsEndpoint('http://localhost:14566').port).toBe('14566');
  });

  test.each(['http://localhost:4566', 'http://sqs.remoto:14566', undefined])('rejeita %p', (url) => {
    expect(() => assertTestSqsEndpoint(url)).toThrow(TestEnvGuardError);
  });
});

describe('assertNoMikroOrmEnvOverrides', () => {
  test('aceita env sem MIKRO_ORM_*', () => {
    expect(() => assertNoMikroOrmEnvOverrides({ DATABASE_URL: 'x', NODE_ENV: 'test' })).not.toThrow();
  });

  test('rejeita qualquer MIKRO_ORM_* e diz quais', () => {
    expect(() =>
      assertNoMikroOrmEnvOverrides({ MIKRO_ORM_CLIENT_URL: 'x', MIKRO_ORM_ALLOW_GLOBAL_CONTEXT: 'true' }),
    ).toThrow(/MIKRO_ORM_ALLOW_GLOBAL_CONTEXT, MIKRO_ORM_CLIENT_URL/);
  });
});

describe('assertEffectiveTestDatabase', () => {
  const executor = (name: unknown) => ({ execute: async () => [{ name }] });

  test('aceita quando o PostgreSQL responde wagering_test', async () => {
    await expect(assertEffectiveTestDatabase(executor('wagering_test'))).resolves.toBeUndefined();
  });

  test.each(['wagering', 'postgres', undefined])('rejeita banco efetivo %p', async (name) => {
    await expect(assertEffectiveTestDatabase(executor(name))).rejects.toBeInstanceOf(TestEnvGuardError);
  });
});
