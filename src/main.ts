import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { correlationMiddleware } from './http/correlation';
import { HttpErrorFilter } from './http/error.filter';
import { APP_CONFIG } from './config/config.module';
import type { AppConfig } from './config/env.schema';
import { logEvent } from './infrastructure/log';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.use(correlationMiddleware);
  app.useGlobalFilters(new HttpErrorFilter());
  const config = app.get<AppConfig>(APP_CONFIG);
  if (config.FAULT_INJECT !== undefined) {
    console.warn(`FAULT_INJECT ativo: ${config.FAULT_INJECT}`);
  }
  const roles = {
    http: config.HTTP_ENABLED,
    consumer: config.CONSUMER_ENABLED,
    outbox: config.OUTBOX_ENABLED,
    pendingWorker: config.PENDING_WORKER_ENABLED,
  };
  if (config.HTTP_ENABLED) {
    await app.listen(config.PORT);
    console.log(`app ouvindo na porta ${config.PORT} (NODE_ENV=${config.NODE_ENV})`);
  } else {
    // sem HTTP (design/02; plano do G4, D6): só os workers; a prontidão sai no stdout
    await app.init();
  }
  logEvent('info', 'ready', { roles, ...(config.HTTP_ENABLED ? { port: config.PORT } : {}) });
}

await bootstrap();
