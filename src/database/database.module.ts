import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/postgresql';
import { APP_CONFIG } from '../config/config.module';
import type { AppConfig } from '../config/env.schema';
import { createOrmConfig } from './mikro-orm.config';
import { MikroOrmTransactionRunner } from './transaction-runner';

export const TRANSACTION_RUNNER = Symbol('TRANSACTION_RUNNER');

/**
 * Expõe o MikroORM (não o EntityManager global): cada operação usa `orm.em.fork()`.
 * Migrations não rodam no boot; ficam no `scripts/migrate.ts` / serviço `migrate` (E3).
 */
@Global()
@Module({
  providers: [
    {
      provide: MikroORM,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Promise<MikroORM> =>
        MikroORM.init({ ...createOrmConfig(config.DATABASE_URL), connect: false }),
    },
    {
      provide: TRANSACTION_RUNNER,
      inject: [MikroORM, APP_CONFIG],
      useFactory: (orm: MikroORM, config: AppConfig): MikroOrmTransactionRunner =>
        new MikroOrmTransactionRunner(orm, { failBeforeCommit: config.FAULT_INJECT === 'fail_before_commit' }),
    },
  ],
  exports: [MikroORM, TRANSACTION_RUNNER],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(MikroORM) private readonly orm: MikroORM) {}

  async onApplicationShutdown(): Promise<void> {
    await this.orm.close(true);
  }
}
