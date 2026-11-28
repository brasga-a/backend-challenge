import { z } from 'zod';

const booleanFlag = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

/** Pontos de fault injection (design/02). Só honrados em NODE_ENV=test (ADR-008 R8). */
export const FAULT_INJECT_POINTS = [
  'crash_after_commit_before_ack',
  'crash_after_publish_before_mark',
  'fail_before_commit',
] as const;

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    PORT: z.coerce.number().int().min(1).max(65_535),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    AWS_REGION: z.string().min(1),
    AWS_ACCESS_KEY_ID: z.string().min(1),
    AWS_SECRET_ACCESS_KEY: z.string().min(1),
    SQS_ENDPOINT: z.url(),
    SQS_WAGER_QUEUE_NAME: z.string().endsWith('.fifo'),
    SQS_WAGER_DLQ_NAME: z.string().endsWith('.fifo'),
    SQS_EVENTS_QUEUE_NAME: z.string().endsWith('.fifo'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']),
    HTTP_ENABLED: booleanFlag,
    CONSUMER_ENABLED: booleanFlag,
    OUTBOX_ENABLED: booleanFlag,
    PENDING_WORKER_ENABLED: booleanFlag,
    FAULT_INJECT: z.enum(FAULT_INJECT_POINTS).optional(),
  })
  .refine((env) => env.FAULT_INJECT === undefined || env.NODE_ENV === 'test', {
    path: ['FAULT_INJECT'],
    message: 'FAULT_INJECT só é permitido com NODE_ENV=test',
  });

export type AppConfig = z.infer<typeof envSchema>;

/**
 * O MikroORM mescla variáveis MIKRO_ORM_* por cima das opções (e lê o `.env` sozinho), então
 * `MIKRO_ORM_ALLOW_GLOBAL_CONTEXT=true` ou `MIKRO_ORM_CLIENT_URL` mudariam a config em silêncio.
 * O boot recusa qualquer uma (plano do G3, D5; revisão do G1, S3).
 */
export function findMikroOrmOverrides(env: Record<string, string | undefined>): string[] {
  return Object.keys(env)
    .filter((key) => key.startsWith('MIKRO_ORM_'))
    .sort();
}
