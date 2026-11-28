import { SQL } from 'bun';
import { requireEnv } from './test-env';

let shared: SQL | undefined;

/** Conexão de teste (Bun.sql). `numeric` chega como string, como no app. */
export function testDb(): SQL {
  shared ??= new SQL({ url: requireEnv('DATABASE_URL'), max: 10 });
  return shared;
}

/** Conexão separada, para segurar um lock enquanto outra transação roda (C3, lock_timeout). */
export function newDbConnection(): SQL {
  return new SQL({ url: requireEnv('DATABASE_URL'), max: 1 });
}

export const newId = (): string => Bun.randomUUIDv7();
