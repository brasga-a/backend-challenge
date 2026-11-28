import { Module } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/postgresql';
import { logEvent } from '../../../infrastructure/log';
import { WagerMetrics } from '../../observability/metrics/wager-metrics';
import { ReconcileWalletUseCase } from '../application/reconcile-wallet.use-case';
import { MikroOrmReconciliationReader } from '../infrastructure/reconciliation.reader';
import type { TransactionRunner } from '../../../application/ports';
import { TRANSACTION_RUNNER } from '../../../database/database.module';
import { CLOCK, ID_GENERATOR } from '../../../infrastructure/system.module';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { CreateWalletUseCase } from '../application/create-wallet.use-case';
import { WalletQueries } from '../application/wallet-queries';
import { WalletController } from './wallet.controller';

@Module({
  controllers: [WalletController],
  providers: [
    {
      provide: CreateWalletUseCase,
      inject: [TRANSACTION_RUNNER, ID_GENERATOR, CLOCK],
      useFactory: (runner: TransactionRunner, ids: IdGenerator, clock: Clock) => new CreateWalletUseCase(runner, ids, clock),
    },
    {
      provide: WalletQueries,
      inject: [TRANSACTION_RUNNER],
      useFactory: (runner: TransactionRunner) => new WalletQueries(runner),
    },
    {
      provide: ReconcileWalletUseCase,
      inject: [MikroORM, WagerMetrics],
      useFactory: (orm: MikroORM, metrics: WagerMetrics) =>
        new ReconcileWalletUseCase(new MikroOrmReconciliationReader(orm), {
          checked: (r) =>
            logEvent('info', 'reconciliation.checked', { walletId: r.walletId, consistent: r.consistent, checkedEntries: r.checkedEntries }),
          // README §9: divergência logada (error), contada e sinalizada; sem valores no log (design/03)
          mismatch: (r) => {
            metrics.reconciliationMismatch();
            logEvent('error', 'reconciliation.mismatch', {
              walletId: r.walletId,
              chainConsistent: r.chainConsistent,
              differenceIsZero: r.difference?.isZero() ?? null,
              checkedEntries: r.checkedEntries,
              reason: r.reason ?? null,
            });
          },
        }),
    },
  ],
})
export class WalletModule {}
