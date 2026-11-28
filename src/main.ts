import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { correlationMiddleware } from './http/correlation';
import { HttpErrorFilter } from './http/error.filter';
import { APP_CONFIG } from './config/config.module';
import type { AppConfig } from './config/env.schema';
import { configureLogger, logEvent } from './infrastructure/log';
import { PinoNestLogger } from './infrastructure/nest-logger';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(new PinoNestLogger());
  app.enableShutdownHooks();
  app.use(correlationMiddleware);
  app.useGlobalFilters(new HttpErrorFilter());
  const config = app.get<AppConfig>(APP_CONFIG);
  configureLogger({ level: config.LOG_LEVEL, instanceId: config.INSTANCE_ID });
  if (config.FAULT_INJECT !== undefined) {
    logEvent('warn', 'fault.enabled', { point: config.FAULT_INJECT });
  }
  const roles = {
    http: config.HTTP_ENABLED,
    consumer: config.CONSUMER_ENABLED,
    outbox: config.OUTBOX_ENABLED,
    pendingWorker: config.PENDING_WORKER_ENABLED,
  };
  if (config.HTTP_ENABLED) {
    await app.listen(config.PORT);
  } else {
    // sem HTTP (design/02; plano do G4, D6): só os workers; a prontidão sai no stdout
    await app.init();
  }
  logEvent('info', 'ready', { roles, ...(config.HTTP_ENABLED ? { port: config.PORT } : {}) });
}

await bootstrap();
