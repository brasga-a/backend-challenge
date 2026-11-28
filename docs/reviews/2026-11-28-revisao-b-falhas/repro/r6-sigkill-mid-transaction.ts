// R6 (revisão B): SIGKILL da instância com a transação financeira aberta (esperando o lock da wallet).
// Esperado: o PostgreSQL faz rollback ao perder a conexão; nada parcial; o reenvio com a mesma key em outra
// instância aplica uma única vez.
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r6-sigkill-mid-transaction.ts
import { applyTestEnv } from '../../../../test/support/test-env';
await applyTestEnv();
const { startApp } = await import('../../../../test/support/app');
const { createWalletHttp, submitWager, wagerBody } = await import('../../../../test/support/http');
const { holdWalletLock, testDb } = await import('../../../../test/support/db');
const { assertLedgerConsistent } = await import('../../../../test/support/assert-ledger-consistent');
const { createScopedQueues, deleteRunQueues, testSqsClient } = await import('../../../../test/support/sqs');
const sqs = testSqsClient();
const queues = await createScopedQueues(sqs, `reviewb-r6-${Date.now().toString(36)}`);
const env = { ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', CONSUMER_ENABLED: 'false' };
const a = await startApp(env);
const w = await createWalletHttp(a.baseUrl, '100.00');
const body = wagerBody(w, { money: { amount: '30.00', currency: 'BRL' } });
const key = `r6-${Bun.randomUUIDv7()}`;
const lock = await holdWalletLock(w.walletId);
const inflight = submitWager(a.baseUrl, body, key).catch((e: Error) => `conexão caiu: ${e.message}`);
await Bun.sleep(500);
await a.kill('SIGKILL');
console.log(`[r6] request em voo: ${typeof (await inflight) === 'string' ? await inflight : 'respondeu?!'}`);
await lock.release();
const db = testDb();
const rows = await db`select count(*)::int n from wager_transactions where wallet_id = ${w.walletId} and kind = 'BET'`;
console.log(`[r6] BETs gravadas depois do crash: ${rows[0].n}`);
const b = await startApp(env);
const r1 = await submitWager(b.baseUrl, body, key);
const r2 = await submitWager(b.baseUrl, body, key);
console.log(`[r6] reenvio: ${r1.status} saldo=${JSON.stringify(r1.body['balance'])}; replay: ${r2.status} replay=${r2.body['idempotentReplay']}`);
await assertLedgerConsistent(w.walletId);
console.log('[r6] assertLedgerConsistent ok');
await b.stop();
await deleteRunQueues(sqs, queues);
process.exit(0);
