import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, type Options } from '@mikro-orm/postgresql';
import { Migration0001Initial } from '../../migrations/Migration0001Initial';
import { Migration0002ResultBalanceCurrency } from '../../migrations/Migration0002ResultBalanceCurrency';
import { InboxMessageSchema, OutboxMessageSchema } from '../modules/messaging/infrastructure/messaging.rows';
import { WagerTransactionSchema } from '../modules/wagering/infrastructure/wager-transaction.rows';
import { LedgerEntrySchema, WalletSchema } from '../modules/wallet/infrastructure/wallet.rows';

/** Todas as tabelas mapeadas, por EntitySchema sobre tipos de linha (ADR-002). */
export const ENTITY_SCHEMAS = [WalletSchema, LedgerEntrySchema, WagerTransactionSchema, OutboxMessageSchema, InboxMessageSchema];

/**
 * Timeouts curtos de conexão: com o PostgreSQL fora, o pool do knex esperaria 60 s
 * por padrão e o /health/ready penduraria em vez de responder 503.
 */
const CONNECT_TIMEOUT_MS = 1_000;
const ACQUIRE_TIMEOUT_MS = 1_500;

export function createOrmConfig(databaseUrl: string): Options {
  return defineConfig({
    clientUrl: databaseUrl,
    entities: ENTITY_SCHEMAS,
    discovery: { disableDynamicFileAccess: true },
    allowGlobalContext: false, // ADR-002 R1; MIKRO_ORM_* é recusado pelo env.schema e pelos scripts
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
