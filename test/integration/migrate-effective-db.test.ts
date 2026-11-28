import { afterAll, describe, expect, test } from 'bun:test';
import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../../src/database/mikro-orm.config';
import { assertEffectiveTestDatabase, TestEnvGuardError } from '../../scripts/lib/test-env-guard';

// Teste T3 da análise da revisão do G1: a checagem do banco efetivo pergunta ao próprio PostgreSQL.
// Usa o banco `postgres` do container de testes (vazio) como "banco errado".
// Teste de infraestrutura: não cria wallet, então dispensa assertLedgerConsistent (handoff do G3, D3).
const TEST_URL = 'postgres://wagering:wagering@localhost:55432/wagering_test';
const OTHER_DB_URL = 'postgres://wagering:wagering@localhost:55432/postgres';

const orms: MikroORM[] = [];
async function connect(url: string): Promise<MikroORM> {
  const orm = await MikroORM.init(createOrmConfig(url));
  orms.push(orm);
  return orm;
}

afterAll(async () => {
  await Promise.all(orms.map((orm) => orm.close(true)));
});

describe('assertEffectiveTestDatabase com PostgreSQL real', () => {
  test('aceita a conexão com wagering_test', async () => {
    const orm = await connect(TEST_URL);
    await expect(assertEffectiveTestDatabase(orm.em.getConnection())).resolves.toBeUndefined();
  });

  test('recusa a conexão com outro banco do mesmo servidor', async () => {
    const orm = await connect(OTHER_DB_URL);
    await expect(assertEffectiveTestDatabase(orm.em.getConnection())).rejects.toBeInstanceOf(TestEnvGuardError);
  });
});
