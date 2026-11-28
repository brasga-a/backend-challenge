// R4 (revisão B): uma wallet travada (hot wallet / lock longo) esgota o pool de 10 conexões da instância, e
// operações em OUTRAS wallets passam a receber 503. O lock é por wallet (INV-C02), mas o pool é global:
// cada request na wallet quente segura uma conexão por até 2 s (lock_timeout) esperando o lock.
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r4-hot-wallet-starves-pool.ts
import { applyTestEnv } from '../../../../test/support/test-env';
await applyTestEnv();
const { startApp } = await import('../../../../test/support/app');
const { createWalletHttp, submitWager, wagerBody } = await import('../../../../test/support/http');
const { holdWalletLock } = await import('../../../../test/support/db');
const { createScopedQueues, deleteRunQueues, testSqsClient } = await import('../../../../test/support/sqs');

const sqs = testSqsClient();
const queues = await createScopedQueues(sqs, `reviewb-r4-${Date.now().toString(36)}`);
const app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', CONSUMER_ENABLED: 'false' });
try {
  const hot = await createWalletHttp(app.baseUrl, '1000.00');
  const cold = await createWalletHttp(app.baseUrl, '1000.00');
  // aquece o token/JWKS para não medir o Keycloak
  await submitWager(app.baseUrl, wagerBody(cold, { money: { amount: '1.00', currency: 'BRL' } }));

  const lock = await holdWalletLock(hot.walletId); // outra instância (ou um request lento) segurando a wallet
  const hotCalls = Array.from({ length: 20 }, () => submitWager(app.baseUrl, wagerBody(hot)));
  await Bun.sleep(100);
  const coldCalls = Array.from({ length: 5 }, () => submitWager(app.baseUrl, wagerBody(cold)));
  const ready = fetch(`${app.baseUrl}/health/ready`).then(async (r) => `${r.status} ${await r.text()}`);
  const coldResults = await Promise.all(coldCalls);
  console.log(`[r4] /health/ready durante a disputa: ${await ready}`);
  const hotResults = await Promise.all(hotCalls);
  await lock.release();
  const summary = (rs: { status: number; body: Record<string, unknown> }[]) =>
    rs.map((r) => `${r.status}${r.status >= 400 ? `/${(r.body['error'] as { code?: string } | undefined)?.code}` : ''}`).join(' ');
  console.log(`[r4] wallet QUENTE (travada): ${summary(hotResults)}`);
  console.log(`[r4] wallet FRIA (sem disputa): ${summary(coldResults)}`);
  const coldFailed = coldResults.filter((r) => r.status === 503).length;
  console.log(coldFailed > 0 ? `[r4] REPRODUZIDO: ${coldFailed}/5 requests na wallet fria receberam 503 por causa do pool` : '[r4] não reproduziu');
} finally {
  await app.stop();
  await deleteRunQueues(sqs, queues);
}
process.exit(0);
