import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../../src/database/mikro-orm.config';
import { MikroOrmTransactionRunner, type TransactionRunnerOptions } from '../../src/database/transaction-runner';
import { requireEnv } from './test-env';

/** ORM e TransactionRunner reais para testes que chamam a aplicação direto (sem HTTP). */
export async function testOrm(options: TransactionRunnerOptions = {}): Promise<{ orm: MikroORM; runner: MikroOrmTransactionRunner }> {
  const orm = await MikroORM.init(createOrmConfig(requireEnv('DATABASE_URL')));
  return { orm, runner: new MikroOrmTransactionRunner(orm, options) };
}
