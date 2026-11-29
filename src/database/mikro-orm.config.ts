import { Migrator } from '@mikro-orm/migrations';
import { defineConfig, type Options } from '@mikro-orm/postgresql';
import { Migration0001Initial } from '../../migrations/Migration0001Initial';
import { Migration0002ResultBalanceCurrency } from '../../migrations/Migration0002ResultBalanceCurrency';
import { Migration0003SingleSettlementWalletOwner } from '../../migrations/Migration0003SingleSettlementWalletOwner';
import { Migration0004OutboxPendingIndex } from '../../migrations/Migration0004OutboxPendingIndex';
import { InboxMessageSchema, OutboxMessageSchema } from '../modules/messaging/infrastructure/messaging.rows';
import { knexLog } from './knex-log';
import { afterCreateConnection, CLIENT_QUERY_TIMEOUT_MS, KEEPALIVE_INITIAL_DELAY_MS } from './pg-connection-guard';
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
        { name: 'Migration0003SingleSettlementWalletOwner', class: Migration0003SingleSettlementWalletOwner },
        { name: 'Migration0004OutboxPendingIndex', class: Migration0004OutboxPendingIndex },
      ],
      tableName: 'mikro_orm_migrations',
      transactional: true,
      allOrNothing: true,
      snapshot: false,
    },
    pool: { min: 0, max: 10, acquireTimeoutMillis: ACQUIRE_TIMEOUT_MS, afterCreate: afterCreateConnection },
    driverOptions: {
      acquireConnectionTimeout: ACQUIRE_TIMEOUT_MS,
      connection: {
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        // partição de rede (plano do G8, D4): o cliente desiste e o keepalive derruba a conexão morta
        query_timeout: CLIENT_QUERY_TIMEOUT_MS,
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
      },
      // avisos do knex trazem a SQL com os valores: vão para o log JSON sem ela (plano do G8, D14)
      log: knexLog,
    },
    debug: false,
  });
}
