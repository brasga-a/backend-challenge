// CLI mínima de migrations: `bun scripts/migrate.ts up|down`.
// up → aplica pendentes; down → reverte até zero. Env por `bun --env-file=…` (fish/bash).
import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../src/database/mikro-orm.config';
import {
  assertEffectiveTestDatabase,
  assertNoMikroOrmEnvOverrides,
  assertTestDatabaseUrl,
  TestEnvGuardError,
} from './lib/test-env-guard';

function fail(message: string): never {
  console.error(`migrate: ${message}`);
  process.exit(1);
}

const command = process.argv[2];
if (command !== 'up' && command !== 'down') fail('uso: bun scripts/migrate.ts up|down');

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) fail('DATABASE_URL não definida');

// down destrói dados: só no banco do compose de testes, qualquer que seja o NODE_ENV (ADR-008 R2).
// up continua livre: o serviço `migrate` do compose de dev roda up no banco de dev.
try {
  assertNoMikroOrmEnvOverrides(process.env);
  if (command === 'down') assertTestDatabaseUrl(databaseUrl);
} catch (error) {
  if (error instanceof TestEnvGuardError) fail(error.message);
  throw error;
}

const orm = await MikroORM.init(createOrmConfig(databaseUrl));
try {
  if (command === 'down') await assertEffectiveTestDatabase(orm.em.getConnection());
  const migrator = orm.getMigrator();
  const executed = command === 'up' ? await migrator.up() : await migrator.down({ to: 0 });
  const names = executed.map((m) => m.name);
  console.log(`migrate ${command}: ${names.length === 0 ? 'nada a fazer' : names.join(', ')}`);
  const pending = (await migrator.getPendingMigrations()).map((m) => m.name);
  const done = (await migrator.getExecutedMigrations()).map((m) => m.name);
  console.log(`executadas: [${done.join(', ')}] · pendentes: [${pending.join(', ')}]`);
} catch (error) {
  if (error instanceof TestEnvGuardError) {
    console.error(`migrate: ${error.message}`);
    process.exitCode = 1;
  } else {
    console.error('migrate: falhou');
    console.error(error);
    process.exitCode = 1;
  }
} finally {
  await orm.close(true);
}
