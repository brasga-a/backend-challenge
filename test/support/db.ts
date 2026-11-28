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

/**
 * Segura o `FOR UPDATE` da wallet numa conexão própria até `release()` (plano do G4, D9): toda transação
 * financeira nessa wallet cai em LOCK_TIMEOUT (55P03) enquanto isso, um transitório real e local.
 */
export async function holdWalletLock(walletId: string): Promise<{ release: () => Promise<void> }> {
  const conn = newDbConnection();
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => undefined;
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holding = conn.begin(async (tx) => {
    await tx`select id from wallets where id = ${walletId} for update`;
    locked();
    await released;
  });
  await isLocked;
  return {
    release: async () => {
      release();
      await holding;
      await conn.close();
    },
  };
}
