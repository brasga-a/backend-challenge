import { Module } from '@nestjs/common';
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
import { InstrumentedWagerProcessor } from '../application/instrumented-wager-processor';
import { describeError, logEvent } from '../../../infrastructure/log';
import { logWagerDecision, logWagerFailure } from '../infrastructure/wager-logging';
import { WageringController } from './wagering.controller';

@Module({
  controllers: [WageringController],
  providers: [
    {
      provide: ProcessWagerTransactionUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK, APP_CONFIG],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock, config: AppConfig) =>
        new ProcessWagerTransactionUseCase(runner, ids, clock, referenceRetryPolicyFrom(config), {
          uniqueRetry: (constraint) => logEvent('warn', 'wager.unique_retry', { constraint }),
          reversalUniqueViolation: () => logEvent('warn', 'wager.unique_retry', { constraint: 'uq_tx_single_reversal' }),
          failed: (transactionId, cause) =>
            logEvent('error', 'wager.invariant_violation', { transactionId, error: describeError(cause) }),
          failedWriteFailed: (cause) => logEvent('error', 'wager.failed_write_failed', { error: describeError(cause) }),
          inboxDuplicate: (messageId) => logEvent('info', 'inbox.duplicate', { messageId }),
        }),
    },
    {
      provide: InstrumentedWagerProcessor,
      inject: [ProcessWagerTransactionUseCase],
      useFactory: (useCase: ProcessWagerTransactionUseCase) =>
        new InstrumentedWagerProcessor(useCase, { decided: logWagerDecision, failed: logWagerFailure }),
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
  exports: [ProcessWagerTransactionUseCase, InstrumentedWagerProcessor, ResolvePendingReferenceUseCase],
})
export class WageringModule {}
