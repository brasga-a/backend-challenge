import { describe, expect, test } from 'bun:test';
import { envSchema } from '../../src/config/env.schema';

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

// plano do G6, D4: INSTANCE_ID opcional (campo instanceId dos logs)
describe('env do G6', () => {
  test('INSTANCE_ID é opcional', () => {
    expect(envSchema.parse(base).INSTANCE_ID).toBeUndefined();
    expect(envSchema.parse({ ...base, INSTANCE_ID: 'app-1' }).INSTANCE_ID).toBe('app-1');
  });

  test('INSTANCE_ID vazio ou longo demais é recusado', () => {
    expect(envSchema.safeParse({ ...base, INSTANCE_ID: '' }).success).toBe(false);
    expect(envSchema.safeParse({ ...base, INSTANCE_ID: 'x'.repeat(65) }).success).toBe(false);
  });
});
