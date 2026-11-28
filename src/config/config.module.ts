import { Global, Module } from '@nestjs/common';
import { z } from 'zod';
import { envSchema, findMikroOrmOverrides, type AppConfig } from './env.schema';

export const APP_CONFIG = Symbol('APP_CONFIG');

/**
 * Valida o ambiente uma única vez. Env inválido derruba o boot (fail fast)
 * com a lista dos campos inválidos.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const overrides = findMikroOrmOverrides(env);
  if (overrides.length > 0) {
    console.error(`config: variáveis MIKRO_ORM_* não são permitidas (${overrides.join(', ')})`);
    process.exit(1);
  }
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    console.error(`config: ambiente inválido\n${z.prettifyError(parsed.error)}`);
    process.exit(1);
  }
  return parsed.data;
}

@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig() }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
