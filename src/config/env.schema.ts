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
