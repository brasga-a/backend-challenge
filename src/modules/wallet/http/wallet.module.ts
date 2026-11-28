import { Module } from '@nestjs/common';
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
  ],
})
export class WalletModule {}
