// G8 F1/F2 (revisão B G1 e G2): queda e partição de rede entre a app e o PostgreSQL no meio da transação
// financeira. Os repros r1 e r2 da revisão B viraram estes testes.
import { afterAll, describe, expect, test } from 'bun:test';
import { MikroORM } from '@mikro-orm/postgresql';
import { LockTimeoutError, TransientError } from '../../src/application/errors';
import { createOrmConfig } from '../../src/database/mikro-orm.config';
import { MikroOrmTransactionRunner } from '../../src/database/transaction-runner';
import { mapError } from '../../src/http/error-envelope';
import { SystemClock, UuidV7Generator } from '../../src/infrastructure/system';
import {
  ProcessWagerTransactionUseCase,
  type WagerRequest,
} from '../../src/modules/wagering/application/process-wager-transaction.use-case';
import { WagerTransactionKind, WagerTransactionStatus } from '../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../src/shared/money';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newDbConnection, newId, testDb } from '../support/db';
import { type FaultProxy, startProxy } from '../support/fault-proxy';
import { testOrm } from '../support/orm';
import { requireEnv } from '../support/test-env';

const ids = new UuidV7Generator();
const clock = new SystemClock();
const direct = await testOrm();
const sql = testDb();
afterAll(() => direct.orm.close(true));

async function proxiedRunner(): Promise<{ proxy: FaultProxy; orm: MikroORM; runner: MikroOrmTransactionRunner }> {
  const url = new URL(requireEnv('DATABASE_URL'));
  const proxy = await startProxy(Number(url.port), '127.0.0.1');
  url.hostname = '127.0.0.1';
  url.port = String(proxy.port);
  const orm = await MikroORM.init(createOrmConfig(url.toString()));
  return { proxy, orm, runner: new MikroOrmTransactionRunner(orm) };
}

async function openWallet(): Promise<{ walletId: string; playerId: string }> {
  const playerId = newId();
  const { wallet } = await new CreateWalletUseCase(direct.runner, ids, clock).execute({
    playerId,
    initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
    correlationId: 'chaos',
  });
  return { walletId: wallet.id, playerId };
}

function bet(w: { walletId: string; playerId: string }): WagerRequest {
  return {
    providerId: 'provider-a',
    externalTransactionId: `chaos-${newId()}`,
    playerId: w.playerId,
    walletId: w.walletId,
    roundId: 'round-chaos',
    gameId: 'game-chaos',
    kind: WagerTransactionKind.Bet,
    money: Money.from({ amount: '10.00', currency: 'BRL' }),
  };
}

async function rowsOf(walletId: string): Promise<Array<{ kind: string; status: string }>> {
  return sql`select kind, status from wager_transactions where wallet_id = ${walletId} and kind <> 'OPENING'`;
}

describe('G8 F1: RST no meio da transação (revisão B, G1)', () => {
  test('vira 503 transitório, nada é gravado como FAILED, e o reenvio com a mesma key é aplicado', async () => {
    const { proxy, orm, runner } = await proxiedRunner();
    try {
      const w = await openWallet();
      const request = bet(w);
      const key = `${request.providerId}:${request.externalTransactionId}`;
      let fired = false;
      const chaos = new ProcessWagerTransactionUseCase(runner, ids, clock, undefined, {
        lockAcquired: () => {
          if (fired) return;
          fired = true;
          proxy.kill('rst'); // a rede cai logo depois do FOR UPDATE
        },
      });

      const error = await chaos.execute({ request, idempotencyKey: key, correlationId: 'chaos-rst' }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(fired).toBe(true);
      expect(error).toBeInstanceOf(TransientError);
      const mapped = mapError(error);
      expect(mapped.status).toBe(503);
      expect(mapped.retryable).toBe(true);
      expect(mapped.message).not.toMatch(/ECONNRESET|select|insert/i); // B1: nada do driver no corpo
      expect(await rowsOf(w.walletId)).toEqual([]);

      // o provedor reenvia com a mesma key: agora passa
      const retry = await new ProcessWagerTransactionUseCase(runner, ids, clock).execute({
        request,
        idempotencyKey: key,
        correlationId: 'chaos-rst-retry',
      });
      expect(retry.transaction.status).toBe(WagerTransactionStatus.Processed);
      expect(retry.idempotentReplay).toBe(false);
      expect(await rowsOf(w.walletId)).toEqual([{ kind: 'BET', status: 'PROCESSED' }]);
      await assertLedgerConsistent(w.walletId);
    } finally {
      await orm.close(true).catch(() => undefined);
      await proxy.close();
    }
  });
});

describe('G8 F2: partição de rede depois do FOR UPDATE (revisão B, G2)', () => {
  test('o servidor solta o lock em poucos segundos e o request termina em 503, sem ficar preso', async () => {
    const { proxy, orm, runner } = await proxiedRunner();
    const other = newDbConnection();
    try {
      const w = await openWallet();
      const request = bet(w);
      const key = `${request.providerId}:${request.externalTransactionId}`;
      let pausedAt = 0;
      const chaos = new ProcessWagerTransactionUseCase(runner, ids, clock, undefined, {
        lockAcquired: () => {
          if (pausedAt !== 0) return;
          pausedAt = performance.now();
          proxy.pause(); // os bytes param de chegar; o TCP continua aberto
        },
      });
      const run = chaos.execute({ request, idempotencyKey: key, correlationId: 'chaos-partition' }).then(
        () => undefined,
        (e: unknown) => e,
      );

      // outra instância tenta a mesma wallet enquanto a partição dura: tem de conseguir o lock
      while (pausedAt === 0) await Bun.sleep(20);
      let lockedAfterMs = -1;
      for (let attempt = 0; attempt < 5 && lockedAfterMs < 0; attempt++) {
        try {
          await other.begin(async (tx) => {
            await tx`set local lock_timeout = '2s'`;
            await tx`select id from wallets where id = ${w.walletId} for update`;
          });
          lockedAfterMs = performance.now() - pausedAt;
        } catch {
          // ainda preso: tenta de novo
        }
      }
      expect(lockedAfterMs).toBeGreaterThan(0);
      expect(lockedAfterMs).toBeLessThan(6_000); // idle_in_transaction_session_timeout = 3s

      const error = await run;
      const elapsed = performance.now() - pausedAt;
      expect(error instanceof TransientError || error instanceof LockTimeoutError).toBe(true);
      expect(mapError(error).status).toBe(503);
      expect(elapsed).toBeLessThan(16_000); // query_timeout do cliente = 12 s, sem esperar o ROLLBACK
      expect(await rowsOf(w.walletId)).toEqual([]);

      // a rede volta: o pool não reaproveita a conexão travada e o reenvio é aplicado
      proxy.resume();
      const retry = await new ProcessWagerTransactionUseCase(runner, ids, clock).execute({
        request,
        idempotencyKey: key,
        correlationId: 'chaos-partition-retry',
      });
      expect(retry.transaction.status).toBe(WagerTransactionStatus.Processed);
      await assertLedgerConsistent(w.walletId);
    } finally {
      await other.close();
      await orm.close(true).catch(() => undefined);
      await proxy.close();
    }
  }, 40_000);
});
