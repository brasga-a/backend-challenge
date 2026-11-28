// R5 (revisão B): Keycloak fora. (a) instância já aquecida e token válido em mãos → deve seguir funcionando
// (JWKS em cache, ADR-006); (b) instância que sobe com o Keycloak fora → 503 retryable, nunca 401.
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r5-keycloak-down.ts
import { applyTestEnv } from '../../../../test/support/test-env';
await applyTestEnv();
const { startApp } = await import('../../../../test/support/app');
const { call, createWalletHttp } = await import('../../../../test/support/http');
const { bearer } = await import('../../../../test/support/auth');
const { createScopedQueues, deleteRunQueues, testSqsClient } = await import('../../../../test/support/sqs');
const compose = (...a: string[]) => Bun.spawn(['docker', 'compose', '-f', 'docker-compose.test.yml', ...a, 'keycloak'], { stdout: 'ignore', stderr: 'ignore' }).exited;
const sqs = testSqsClient();
const queues = await createScopedQueues(sqs, `reviewb-r5-${Date.now().toString(36)}`);
const env = { ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', CONSUMER_ENABLED: 'false' };
const warm = await startApp(env);
let cold: Awaited<ReturnType<typeof startApp>> | undefined;
try {
  await createWalletHttp(warm.baseUrl, '10.00'); // aquece JWKS
  const auth = await bearer('operator');
  await compose('stop');
  const a = await call(warm.baseUrl, 'POST', '/wallets', { playerId: Bun.randomUUIDv7(), initialBalance: { amount: '1.00', currency: 'BRL' } }, auth);
  console.log(`[r5a] instância aquecida, Keycloak fora: POST /wallets → ${a.status}`);
  cold = await startApp(env);
  const b = await call(cold.baseUrl, 'POST', '/wallets', { playerId: Bun.randomUUIDv7(), initialBalance: { amount: '1.00', currency: 'BRL' } }, auth);
  console.log(`[r5b] instância nova, Keycloak fora: POST /wallets → ${b.status} ${JSON.stringify(b.body)}`);
} finally {
  await compose('start');
  await warm.stop();
  await cold?.stop();
  await deleteRunQueues(sqs, queues);
}
process.exit(0);
