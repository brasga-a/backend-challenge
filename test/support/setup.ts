// Preload dos testes de integração e concorrência (ADR-008 § Bootstrap único por execução).
// É passado por `--preload` nos scripts test:integration/test:concurrency (e não pelo bunfig global),
// para que `bun run test:unit` continue rodando sem infraestrutura.
import { afterAll } from 'bun:test';
import { SQL } from 'bun';
import { ListQueuesCommand } from '@aws-sdk/client-sqs';
import { applyTestEnv, requireEnv } from './test-env';
import { createRunQueues, deleteRunQueues, testSqsClient } from './sqs';

const HINT = 'rode `docker compose -f docker-compose.test.yml up -d --wait`';

await applyTestEnv();

const sql = new SQL({ url: requireEnv('DATABASE_URL'), max: 1, connectionTimeout: 2 });
try {
  await sql`select 1`;
} catch (error) {
  throw new Error(`PostgreSQL de testes inacessível (${String(error)}); ${HINT}`);
} finally {
  await sql.close();
}

const sqs = testSqsClient();
try {
  await sqs.send(new ListQueuesCommand({}));
} catch (error) {
  throw new Error(`LocalStack de testes inacessível (${String(error)}); ${HINT}`);
}

// G5: Keycloak do compose de testes (sem profile a partir do G5; plano D3)
try {
  const res = await fetch(`${requireEnv('AUTH_ISSUER_URL')}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(3_000) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
} catch (error) {
  throw new Error(`Keycloak de testes inacessível (${String(error)}); ${HINT}`);
}

const migrate = Bun.spawn(['bun', 'scripts/migrate.ts', 'up'], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
if ((await migrate.exited) !== 0) {
  throw new Error(`migration:up falhou no preload:\n${await new Response(migrate.stderr).text()}`);
}

const runId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const queues = await createRunQueues(sqs, runId);
process.env['TEST_RUN_ID'] = runId;
process.env['SQS_WAGER_QUEUE_NAME'] = queues.wager;
process.env['SQS_WAGER_DLQ_NAME'] = queues.dlq;
process.env['SQS_EVENTS_QUEUE_NAME'] = queues.events;

afterAll(async () => {
  await deleteRunQueues(sqs, queues);
  sqs.destroy();
});
