import { Global, Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';
import { WagerMetrics } from './wager-metrics';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [{ provide: WagerMetrics, useFactory: () => new WagerMetrics() }],
  exports: [WagerMetrics],
})
export class MetricsModule {}
