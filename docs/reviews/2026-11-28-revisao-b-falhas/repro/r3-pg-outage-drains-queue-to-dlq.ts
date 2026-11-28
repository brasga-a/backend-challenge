// R3 (revisão B): PostgreSQL fora por ~90 s com mensagens na fila de entrada, tempos de PRODUÇÃO
// (VisibilityTimeout 30 s, teto de backoff 60 s, maxReceiveCount 5).
// Pergunta: o consumer continua puxando mensagens durante a queda; cada uma falha como transitória e o
// backoff 2,4,8,16,32 s esgota o maxReceiveCount em ~62 s. As mensagens vão para a DLQ por um problema
// TRANSITÓRIO (README §3: "PostgreSQL e SQS podem ficar temporariamente indisponíveis")?
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r3-pg-outage-drains-queue-to-dlq.ts [outageSeconds]
import { applyTestEnv } from '../../../../test/support/test-env';
await applyTestEnv();
process.env['SQS_VISIBILITY_TIMEOUT_S'] = '30';
const { startApp } = await import('../../../../test/support/app');
const { createWalletHttp } = await import('../../../../test/support/http');
const { newMessage } = await import('../../../../test/support/messaging');
const { createScopedQueues, deleteRunQueues, drainQueue, queueDepth, sendWagerMessage, testSqsClient } = await import(
  '../../../../test/support/sqs'
);
const { startProxy } = await import('./tcp-proxy');
const { SQL } = await import('bun');

const OUTAGE_S = Number(process.argv[2] ?? 90);
const N = 5;
const url = new URL(process.env['DATABASE_URL'] ?? '');
const direct = new SQL({ url: url.toString(), max: 1 });
const sqs = testSqsClient();
const queues = await createScopedQueues(sqs, `reviewb-r3-${Date.now().toString(36)}`);
let proxy = await startProxy(Number(url.port), '127.0.0.1');
const proxyPort = proxy.port;
const viaProxy = new URL(url.toString());
viaProxy.hostname = '127.0.0.1';
viaProxy.port = String(proxyPort);
const app = await startApp({
  ...queues.env,
  DATABASE_URL: viaProxy.toString(),
  OUTBOX_ENABLED: 'false',
  PENDING_WORKER_ENABLED: 'false',
});
try {
  const wallets = [];
  for (let i = 0; i < N; i++) wallets.push(await createWalletHttp(app.baseUrl, '100.00'));
  console.log(`[r3] ${N} wallets criadas; derrubando o PostgreSQL (proxy fechado) por ${OUTAGE_S} s`);
  await proxy.close();
  const t0 = Date.now();
  const messageIds: string[] = [];
  for (const w of wallets) {
    const m = newMessage(w, { kind: 'BET', money: { amount: '10.00', currency: 'BRL' } });
    messageIds.push(m.messageId as string);
    await sendWagerMessage(sqs, queues.wagerUrl, m);
  }
  while (Date.now() - t0 < OUTAGE_S * 1000) {
    await Bun.sleep(10_000);
    const d = await queueDepth(sqs, queues.wagerUrl);
    const dl = await queueDepth(sqs, queues.dlqUrl);
    console.log(`[r3] t+${Math.round((Date.now() - t0) / 1000)} s  fila: visíveis=${d.visible} em voo=${d.inFlight}  DLQ=${dl.visible}`);
  }
  proxy = await startProxy(Number(url.port), '127.0.0.1', proxyPort);
  console.log('[r3] PostgreSQL de volta; esperando 40 s');
  await Bun.sleep(40_000);
  const dead = await drainQueue(sqs, queues.dlqUrl, 2_000);
  const processed = await direct`select count(*)::int as n from wager_transactions
                                 where wallet_id in ${direct(wallets.map((w) => w.walletId))} and kind = 'BET'`;
  console.log(`[r3] RESULTADO: ${N} apostas enviadas; ${processed[0].n} processadas; ${dead.length} na DLQ ` +
    `(receiveCount: ${dead.map((m) => m.Attributes?.['ApproximateReceiveCount']).join(',')})`);
  const retries = app.events('consumer.retry_scheduled').length;
  console.log(`[r3] consumer.retry_scheduled=${retries}; consumer.dead_lettered=${app.events('consumer.dead_lettered').length}`);
} finally {
  await app.stop();
  await proxy.close().catch(() => undefined);
  await deleteRunQueues(sqs, queues);
  await direct.close();
}
process.exit(0);
