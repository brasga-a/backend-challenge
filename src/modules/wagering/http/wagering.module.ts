import { Logger, Module } from '@nestjs/common';
import type { TransactionRunner } from '../../../application/ports';
import { TRANSACTION_RUNNER } from '../../../database/database.module';
import { CLOCK, ID_GENERATOR } from '../../../infrastructure/system.module';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { ProcessWagerTransactionUseCase } from '../application/process-wager-transaction.use-case';
import { TransactionQueries } from '../application/transaction-queries';
import { APP_CONFIG } from '../../../config/config.module';
import type { AppConfig } from '../../../config/env.schema';
import { referenceRetryPolicyFrom } from '../../../config/retry-policy';
import { ResolvePendingReferenceUseCase } from '../application/resolve-pending-reference.use-case';
import { PendingReferenceWorker } from '../infrastructure/pending-reference.worker';
import { WageringController } from './wagering.controller';

const logger = new Logger('ProcessWagerTransaction');

@Module({
  controllers: [WageringController],
  providers: [
    {
      provide: ProcessWagerTransactionUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK, APP_CONFIG],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock, config: AppConfig) =>
        new ProcessWagerTransactionUseCase(runner, ids, clock, referenceRetryPolicyFrom(config), {
          uniqueRetry: (constraint) => logger.warn(`23505 em ${constraint}: reexecutando uma vez (ADR-004)`),
          reversalUniqueViolation: () => logger.warn('23505 em uq_tx_single_reversal: reexecutando uma vez (ADR-007)'),
          failed: (transactionId, cause) =>
            logger.error(`transação ${transactionId} gravada como FAILED: ${cause instanceof Error ? cause.message : String(cause)}`),
          failedWriteFailed: (cause) =>
            logger.error(`gravação de FAILED falhou: ${cause instanceof Error ? cause.message : String(cause)}`),
          inboxDuplicate: (messageId) => logger.log(`inbox: messageId ${messageId} repetido, replay (inbox_duplicates_total)`),
        }),
    },
    {
      provide: ResolvePendingReferenceUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK, APP_CONFIG],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock, config: AppConfig) =>
        new ResolvePendingReferenceUseCase(runner, ids, clock, referenceRetryPolicyFrom(config), {
          resolved: (r) => PendingReferenceWorker.log(r),
        }),
    },
    {
      provide: TransactionQueries,
      inject: [TRANSACTION_RUNNER],
      useFactory: (runner: TransactionRunner) => new TransactionQueries(runner),
    },
  ],
  exports: [ProcessWagerTransactionUseCase, ResolvePendingReferenceUseCase],
})
export class WageringModule {}
