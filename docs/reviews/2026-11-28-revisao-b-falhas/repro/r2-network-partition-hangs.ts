// R2 (revisão B): partição de rede com o PostgreSQL no meio da transação financeira (bytes param de chegar,
// TCP continua aberto: o que acontece num failover, num NAT/LB que some ou num `docker pause`).
// Pergunta: quanto tempo o request (e a conexão do pool) fica preso? O statement_timeout de 5 s é do SERVIDOR
// e não dispara se o servidor não recebe nada; o driver não tem query_timeout nem keepalive configurados.
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r2-network-partition-hangs.ts
import { MikroORM } from '@mikro-orm/postgresql';
import { createOrmConfig } from '../../../../src/database/mikro-orm.config';
import { MikroOrmTransactionRunner } from '../../../../src/database/transaction-runner';
import { SystemClock, UuidV7Generator } from '../../../../src/infrastructure/system';
import { ProcessWagerTransactionUseCase } from '../../../../src/modules/wagering/application/process-wager-transaction.use-case';
import { WagerTransactionKind } from '../../../../src/modules/wagering/domain/wager-transaction';
import { CreateWalletUseCase } from '../../../../src/modules/wallet/application/create-wallet.use-case';
import { Money } from '../../../../src/shared/money';
import { startProxy } from './tcp-proxy';

const CAP_MS = Number(process.argv[2] ?? 60_000);
const url = new URL(process.env['DATABASE_URL'] ?? '');
const ids = new UuidV7Generator();
const clock = new SystemClock();
const proxy = await startProxy(Number(url.port), '127.0.0.1');
const viaProxy = new URL(url.toString());
viaProxy.hostname = '127.0.0.1';
viaProxy.port = String(proxy.port);
const orm = await MikroORM.init(createOrmConfig(viaProxy.toString()));
const runner = new MikroOrmTransactionRunner(orm);
const { wallet } = await new CreateWalletUseCase(runner, ids, clock).execute({
  playerId: ids.next(),
  initialBalance: Money.from({ amount: '100.00', currency: 'BRL' }),
  correlationId: 'r2',
});
const useCase = new ProcessWagerTransactionUseCase(runner, ids, clock, undefined, { lockAcquired: () => proxy.pause() });
const started = performance.now();
const run = useCase
  .execute({
    request: {
      providerId: 'provider-a', externalTransactionId: `r2-${ids.next()}`, playerId: wallet.playerId, walletId: wallet.id,
      roundId: 'r', gameId: 'g', kind: WagerTransactionKind.Bet, money: Money.from({ amount: '10.00', currency: 'BRL' }),
    },
    idempotencyKey: `r2-${ids.next()}`,
    correlationId: 'r2',
  })
  .then((r) => `terminou: ${r.transaction.status}`, (e: Error) => `erro: ${e.constructor.name}: ${e.message.slice(0, 120)}`);
// do lado do servidor: a transação fica "idle in transaction" segurando o FOR UPDATE da wallet
const { SQL } = await import('bun');
const direct = new SQL({ url: url.toString(), max: 1 });
await Bun.sleep(8_000);
const activity = await direct`select state, now() - state_change as idle_for from pg_stat_activity
                               where datname = current_database() and state like 'idle in transaction%'`;
console.log(`[r2] servidor depois de 8 s: ${JSON.stringify(activity)}`);
const other = await direct
  .begin(async (tx) => {
    await tx`set local lock_timeout = '2s'`;
    await tx`select id from wallets where id = ${wallet.id} for update`;
    return 'outra instância conseguiu o lock';
  })
  .catch((e: Error) => `outra instância na mesma wallet: ${e.message}`);
console.log(`[r2] ${other}`);
await direct.close();
const cap = Bun.sleep(CAP_MS).then(() => `AINDA PRESO depois de ${CAP_MS / 1000} s`);
const outcome = await Promise.race([run, cap]);
console.log(`[r2] ${outcome} (${((performance.now() - started) / 1000).toFixed(1)} s)`);
proxy.resume();
proxy.kill('fin');
await orm.close(true).catch(() => undefined);
await proxy.close();
process.exit(0);
