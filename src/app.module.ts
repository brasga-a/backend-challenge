import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { AuthModule } from './modules/auth/auth.module';
import { DatabaseModule } from './database/database.module';
import { SystemModule } from './infrastructure/system.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { HealthModule } from './modules/observability/health/health.module';
import { MetricsModule } from './modules/observability/metrics/metrics.module';
import { WageringModule } from './modules/wagering/http/wagering.module';
import { WalletModule } from './modules/wallet/http/wallet.module';

@Module({
  imports: [ConfigModule, MetricsModule, AuthModule, DatabaseModule, SystemModule, HealthModule, WalletModule, WageringModule, MessagingModule],
})
export class AppModule {}
