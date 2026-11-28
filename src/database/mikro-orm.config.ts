import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, type Options } from '@mikro-orm/postgresql';
import { Migration0001Initial } from '../../migrations/Migration0001Initial';
import { Migration0002ResultBalanceCurrency } from '../../migrations/Migration0002ResultBalanceCurrency';

/**
 * Timeouts curtos de conexão: com o PostgreSQL fora, o pool do knex esperaria 60 s
 * por padrão e o /health/ready penduraria em vez de responder 503.
 */
const CONNECT_TIMEOUT_MS = 1_000;
const ACQUIRE_TIMEOUT_MS = 1_500;

export function createOrmConfig(databaseUrl: string): Options {
  return defineConfig({
    clientUrl: databaseUrl,
    entities: [],
    discovery: { warnWhenNoEntities: false },
    extensions: [Migrator],
    migrations: {
      migrationsList: [
        { name: 'Migration0001Initial', class: Migration0001Initial },
        { name: 'Migration0002ResultBalanceCurrency', class: Migration0002ResultBalanceCurrency },
      ],
      tableName: 'mikro_orm_migrations',
      transactional: true,
      allOrNothing: true,
      snapshot: false,
    },
    pool: { min: 0, max: 10, acquireTimeoutMillis: ACQUIRE_TIMEOUT_MS },
    driverOptions: {
      acquireConnectionTimeout: ACQUIRE_TIMEOUT_MS,
      connection: { connectionTimeoutMillis: CONNECT_TIMEOUT_MS },
    },
    debug: false,
  });
}
