import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { APP_CONFIG } from './config/config.module';
import type { AppConfig } from './config/env.schema';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  const config = app.get<AppConfig>(APP_CONFIG);
  if (config.FAULT_INJECT !== undefined) {
    console.warn(`FAULT_INJECT ativo: ${config.FAULT_INJECT}`);
  }
  await app.listen(config.PORT);
  console.log(`app ouvindo na porta ${config.PORT} (NODE_ENV=${config.NODE_ENV})`);
}

await bootstrap();
