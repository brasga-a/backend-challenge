// CLI mínima de migrations: `bun scripts/migrate.ts up|down`.
// up → aplica pendentes; down → reverte até zero. Env por `bun --env-file=…` (fish/bash).
import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../src/database/mikro-orm.config';

const TEST_DATABASE = ':55432/wagering_test';

function fail(message: string): never {
  console.error(`migrate: ${message}`);
  process.exit(1);
}

const command = process.argv[2];
if (command !== 'up' && command !== 'down') fail('uso: bun scripts/migrate.ts up|down');

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) fail('DATABASE_URL não definida');

// down destrói dados: com NODE_ENV=test só aceita o banco do compose de testes (ADR-008 R2).
if (process.env['NODE_ENV'] === 'test' && !databaseUrl.includes(TEST_DATABASE)) {
  fail(`NODE_ENV=test exige DATABASE_URL do compose de testes (${TEST_DATABASE}); abortado`);
}

const orm = await MikroORM.init(createOrmConfig(databaseUrl));
try {
  const migrator = orm.getMigrator();
  const executed = command === 'up' ? await migrator.up() : await migrator.down({ to: 0 });
  const names = executed.map((m) => m.name);
  console.log(`migrate ${command}: ${names.length === 0 ? 'nada a fazer' : names.join(', ')}`);
  const pending = (await migrator.getPendingMigrations()).map((m) => m.name);
  const done = (await migrator.getExecutedMigrations()).map((m) => m.name);
  console.log(`executadas: [${done.join(', ')}] · pendentes: [${pending.join(', ')}]`);
} catch (error) {
  console.error('migrate: falhou');
  console.error(error);
  process.exitCode = 1;
} finally {
  await orm.close(true);
}
