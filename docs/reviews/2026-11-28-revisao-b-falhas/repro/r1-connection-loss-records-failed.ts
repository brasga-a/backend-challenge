// R1 (revisão B): queda de conexão com o PostgreSQL no meio da transação financeira.
// Pergunta: um erro de REDE (transitório por natureza) vira INVARIANT e grava a aposta como FAILED (terminal)?
//
// Rodar (com o compose de testes de pé e migrations aplicadas):
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r1-connection-loss-records-failed.ts
import { SQL } from 'bun';
import { MikroORM } from '@mikro-orm/postgresql';
import { classifyPersistenceError } from '../../../../src/application/persistence-error';
import { createOrmConfig } from '../../../../src/database/mikro-orm.config';
import { MikroOrmTransactionRunner, normalizeDatabaseError } from '../../../../src/database/transaction-runner';
import { mapError } from '../../../../src/http/error-envelope';
import { SystemClock, UuidV7Generator } from '../../../../src/infrastructure/system';
import { ProcessWagerTransactionUseCase } from '../../../../src/modules/wagering/application/process-wager-transaction.use-case';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../../../src/shared/money';
import { startProxy } from './tcp-proxy';

const url = new URL(process.env['DATABASE_URL'] ?? '');
const direct = new SQL({ url: url.toString(), max: 2 });
const ids = new UuidV7Generator();
const clock = new SystemClock();

async function scenario(mode: 'fin' | 'rst' | 'terminate'): Promise<void> {
  const proxy = await startProxy(Number(url.port), url.hostname === 'localhost' ? '127.0.0.1' : url.hostname);
  const viaProxy = new URL(url.toString());
  viaProxy.hostname = '127.0.0.1';
  viaProxy.port = String(proxy.port);
  const orm = await MikroORM.init(createOrmConfig(viaProxy.toString()));
  const runner = new MikroOrmTransactionRunner(orm);
  const wallet = (
    await new CreateWalletUseCase(runner, ids, clock).execute({
      playerId: ids.next(),
      initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
      correlationId: 'r1',
    })
  ).wallet;

  let fired = false;
  const useCase = new ProcessWagerTransactionUseCase(runner, ids, clock, undefined, {
    lockAcquired: () => {
      if (fired) return;
      fired = true;
      if (mode === 'terminate') {
        // mata o backend que segura o lock da wallet (57P01), como um restart/failover do PostgreSQL
        void direct`select pg_terminate_backend(pid) from pg_locks l join pg_class c on c.oid = l.relation
                    where c.relname = 'wallets' and l.mode = 'RowShareLock' and pid <> pg_backend_pid()`;
      } else {
        proxy.kill(mode); // a rede cai logo depois do FOR UPDATE
      }
    },
  });

  let outcome: string;
  try {
    const result = await useCase.execute({
      request: {
        providerId: 'provider-a',
        externalTransactionId: `r1-${ids.next()}`,
        playerId: wallet.playerId,
        walletId: wallet.id,
        roundId: 'round-r1',
        gameId: 'game-r1',
        kind: WagerTransactionKind.Bet,
        money: Money.from({ amount: '10.00', currency: 'BRL' }),
      },
      idempotencyKey: `r1-key-${ids.next()}`,
      correlationId: 'r1',
    });
    outcome = `resultado: status=${result.transaction.status} failureCode=${result.transaction.failureCode ?? '-'}`;
  } catch (error) {
    const normalized = normalizeDatabaseError(error);
    const http = mapError(normalized);
    outcome = `exceção: ${(error as Error).constructor.name} (${classifyPersistenceError(normalized).type}) → HTTP ${http.status} ${http.code}`;
  }
  const rows = await direct`select kind, status, failure_code from wager_transactions where wallet_id = ${wallet.id} order by created_at`;
  console.log(`[${mode}] ${outcome}`);
  console.log(`[${mode}] linhas no banco: ${JSON.stringify(rows)}`);
  await orm.close(true);
  await proxy.close();
}

/** Mesma classificação, isolada: o que o driver devolve em cada queda e o que a aplicação decide. */
async function rawClassification(): Promise<void> {
  for (const mode of ['fin', 'rst', 'refused'] as const) {
    const proxy = await startProxy(Number(url.port), '127.0.0.1');
    const viaProxy = new URL(url.toString());
    viaProxy.hostname = '127.0.0.1';
    viaProxy.port = String(proxy.port);
    const orm = await MikroORM.init(createOrmConfig(viaProxy.toString()));
    const runner = new MikroOrmTransactionRunner(orm);
    if (mode === 'refused') await proxy.close();
    try {
      await runner.financial(async (repos) => {
        await repos.wallets.lockById(ids.next());
        if (mode !== 'refused') proxy.kill(mode);
        await repos.transactions.findByKey('provider-a', 'x');
      });
      console.log(`[raw ${mode}] sem erro?!`);
    } catch (error) {
      const e = error as Error & { sqlState?: string; cause?: { code?: unknown; message?: string } };
      console.log(
        `[raw ${mode}] ${e.constructor.name} sqlState=${String(e.sqlState)} cause.code=${String(e.cause?.code)} ` +
          `→ ${classifyPersistenceError(error).type} → HTTP ${mapError(error).status}`,
      );
    }
    await orm.close(true).catch(() => undefined);
    if (mode !== 'refused') await proxy.close();
  }
}

await rawClassification();
for (const mode of ['fin', 'rst', 'terminate'] as const) await scenario(mode);
await direct.close();
