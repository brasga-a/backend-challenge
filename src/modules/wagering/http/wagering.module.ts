import { Module } from '@nestjs/common';
import type { TransactionRunner } from '../../../application/ports';
import { APP_CONFIG } from '../../../config/config.module';
import type { AppConfig } from '../../../config/env.schema';
import { referenceRetryPolicyFrom } from '../../../config/retry-policy';
import { TRANSACTION_RUNNER } from '../../../database/database.module';
import { CLOCK, ID_GENERATOR } from '../../../infrastructure/system.module';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { WagerMetrics } from '../../observability/metrics/wager-metrics';
import { InstrumentedWagerProcessor } from '../application/instrumented-wager-processor';
import { ProcessWagerTransactionUseCase } from '../application/process-wager-transaction.use-case';
import { ResolvePendingReferenceUseCase } from '../application/resolve-pending-reference.use-case';
import { TransactionQueries } from '../application/transaction-queries';
import { pendingObserver, processWagerObserver, wagerOutcomeObserver } from '../infrastructure/wager-observers';
import { WageringController } from './wagering.controller';

@Module({
  controllers: [WageringController],
  providers: [
    {
      provide: ProcessWagerTransactionUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK, APP_CONFIG, WagerMetrics],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock, config: AppConfig, metrics: WagerMetrics) =>
        new ProcessWagerTransactionUseCase(runner, ids, clock, referenceRetryPolicyFrom(config), processWagerObserver(metrics)),
    },
    {
      provide: InstrumentedWagerProcessor,
      inject: [ProcessWagerTransactionUseCase, WagerMetrics],
      useFactory: (useCase: ProcessWagerTransactionUseCase, metrics: WagerMetrics) =>
        new InstrumentedWagerProcessor(useCase, wagerOutcomeObserver(metrics)),
    },
    {
      provide: ResolvePendingReferenceUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK, APP_CONFIG, WagerMetrics],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock, config: AppConfig, metrics: WagerMetrics) =>
        new ResolvePendingReferenceUseCase(runner, ids, clock, referenceRetryPolicyFrom(config), pendingObserver(metrics)),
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
