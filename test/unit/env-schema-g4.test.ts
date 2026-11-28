import { describe, expect, test } from 'bun:test';
import { envSchema, TEST_ONLY_TIMINGS } from '../../src/config/env.schema';

const base = {
  NODE_ENV: 'test',
  PORT: '13000',
  DATABASE_URL: 'postgres://u:p@localhost:55432/wagering_test',
  AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'test',
  AWS_SECRET_ACCESS_KEY: 'test',
  SQS_ENDPOINT: 'http://localhost:14566',
  SQS_WAGER_QUEUE_NAME: 'a.fifo',
  SQS_WAGER_DLQ_NAME: 'b.fifo',
  SQS_EVENTS_QUEUE_NAME: 'c.fifo',
  LOG_LEVEL: 'info',
};

describe('env de tempo só em teste (plano do G4, D3)', () => {
  test('sem nada informado, os padrões das ADRs', () => {
    const parsed = envSchema.parse({ ...base, NODE_ENV: 'production' });
    for (const [key, value] of Object.entries(TEST_ONLY_TIMINGS)) expect(parsed[key as keyof typeof TEST_ONLY_TIMINGS]).toBe(value);
  });

  test('NODE_ENV=test aceita encurtar', () => {
    const parsed = envSchema.parse({ ...base, PENDING_TTL_MS: '500', SQS_RETRY_MAX_DELAY_S: '1', SHUTDOWN_GRACE_MS: '0' });
    expect(parsed.PENDING_TTL_MS).toBe(500);
    expect(parsed.SQS_RETRY_MAX_DELAY_S).toBe(1);
    expect(parsed.SHUTDOWN_GRACE_MS).toBe(0);
  });

  for (const env of ['development', 'production']) {
    test(`NODE_ENV=${env} recusa valor diferente do padrão`, () => {
      const parsed = envSchema.safeParse({ ...base, NODE_ENV: env, PENDING_TTL_MS: '500' });
      expect(parsed.success).toBe(false);
      expect(JSON.stringify(parsed.error?.issues)).toContain('PENDING_TTL_MS');
    });
  }

  test(`NODE_ENV=development aceita o valor padrão escrito explicitamente`, () => {
    expect(envSchema.safeParse({ ...base, NODE_ENV: 'development', PENDING_TTL_MS: '3600000' }).success).toBe(true);
  });

  test('flags de papel: padrão true, "false" desliga', () => {
    const parsed = envSchema.parse({ ...base, HTTP_ENABLED: 'false', CONSUMER_ENABLED: 'false' });
    expect([parsed.HTTP_ENABLED, parsed.CONSUMER_ENABLED, parsed.OUTBOX_ENABLED, parsed.PENDING_WORKER_ENABLED]).toEqual([false, false, true, true]);
  });
});
