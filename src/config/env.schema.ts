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

/**
 * Tempos que só os testes podem encurtar (plano do G4, D3). Fora de NODE_ENV=test o valor precisa ser o padrão
 * das ADRs: ADR-011 (shutdown 20 s, teto de 60 s no backoff de visibilidade) e ADR-009 (1 s → 5 min, 12 tentativas
 * ou 1 h, worker a cada 1 s).
 */
export const TEST_ONLY_TIMINGS = {
  SHUTDOWN_GRACE_MS: 20_000,
  SQS_RETRY_MAX_DELAY_S: 60,
  PENDING_BASE_DELAY_MS: 1_000,
  PENDING_MAX_DELAY_MS: 300_000,
  PENDING_MAX_ATTEMPTS: 12,
  PENDING_TTL_MS: 3_600_000,
  PENDING_WORKER_INTERVAL_MS: 1_000,
} as const;

type TimingKey = keyof typeof TEST_ONLY_TIMINGS;

const timing = (key: TimingKey, min = 1) => z.coerce.number().int().min(min).default(TEST_ONLY_TIMINGS[key]);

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
    /** Campo `instanceId` dos logs (design/03; plano do G6, D4). Ausente → `<hostname>-<pid>`. */
    INSTANCE_ID: z.string().min(1).max(64).optional(),
    HTTP_ENABLED: booleanFlag,
    CONSUMER_ENABLED: booleanFlag,
    OUTBOX_ENABLED: booleanFlag,
    PENDING_WORKER_ENABLED: booleanFlag,
    FAULT_INJECT: z.enum(FAULT_INJECT_POINTS).optional(),
    SHUTDOWN_GRACE_MS: timing('SHUTDOWN_GRACE_MS', 0),
    SQS_RETRY_MAX_DELAY_S: timing('SQS_RETRY_MAX_DELAY_S'),
    PENDING_BASE_DELAY_MS: timing('PENDING_BASE_DELAY_MS'),
    PENDING_MAX_DELAY_MS: timing('PENDING_MAX_DELAY_MS'),
    PENDING_MAX_ATTEMPTS: timing('PENDING_MAX_ATTEMPTS'),
    PENDING_TTL_MS: timing('PENDING_TTL_MS'),
    PENDING_WORKER_INTERVAL_MS: timing('PENDING_WORKER_INTERVAL_MS'),
  })
  .refine((env) => env.FAULT_INJECT === undefined || env.NODE_ENV === 'test', {
    path: ['FAULT_INJECT'],
    message: 'FAULT_INJECT só é permitido com NODE_ENV=test',
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'test') return;
    for (const key of Object.keys(TEST_ONLY_TIMINGS) as TimingKey[]) {
      if (env[key] !== TEST_ONLY_TIMINGS[key]) {
        ctx.addIssue({ code: 'custom', path: [key], message: `${key} só pode mudar com NODE_ENV=test (padrão ${TEST_ONLY_TIMINGS[key]})` });
      }
    }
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
