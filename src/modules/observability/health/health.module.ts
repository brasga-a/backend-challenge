import { Module } from '@nestjs/common';
import { MikroORM } from '@mikro-orm/postgresql';
import { APP_CONFIG } from '../../../config/config.module';
import type { AppConfig } from '../../../config/env.schema';
import { createOrmConfig } from '../../../database/mikro-orm.config';
import { HealthController } from './health.controller';
import { HEALTH_ORM, HealthService } from './health.service';

@Module({
  controllers: [HealthController],
  providers: [
    {
      // pool próprio de 2 conexões (plano do G8, D9; revisão B M1): uma wallet disputada que esgote o pool
      // principal não derruba o /health/ready, e o probe não disputa conexão com as transações
      provide: HEALTH_ORM,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): Promise<MikroORM> => {
        const base = createOrmConfig(config.DATABASE_URL);
        return MikroORM.init({ ...base, pool: { ...base.pool, min: 0, max: 2 }, connect: false });
      },
    },
    HealthService,
  ],
})
export class HealthModule {}
