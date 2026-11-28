// Teste de carga (README §14, design/04 § Carga, plano do G7 D1–D12).
//
//   docker compose -f docker-compose.test.yml up -d --wait
//   bun run test:load                                  # os 3 cenários
//   bun run test:load --scenario hot --duration 30     # um cenário, mais curto
//
// Sobe as instâncias da app por Bun.spawn contra o compose de testes (D1), dispara operações HTTP em laço
// fechado (D5), mede no cliente e no /metrics (D7/D8), valida ledger e reconciliação de todas as wallets (D10)
// e grava test/load/results/<cenário>-<data>.json (D9). Sai com 1 se a rodada for inválida.
import { cpus, totalmem } from 'node:os';
import { parseArgs } from 'node:util';
import { ListQueuesCommand } from '@aws-sdk/client-sqs';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { getToken } from '../support/auth';
import { newId, testDb } from '../support/db';
import { applyTestEnv } from '../support/test-env';
import { createScopedQueues, deleteRunQueues, testSqsClient } from '../support/sqs';
import { type LoadWallet, INITIAL_BALANCE, createRng, planOperation, recordOutcome } from './scenario';
import { histogramDeltaQuantile, seriesDeltas, snapshotAll, startGaugeSampler, summedDelta } from './scrape';
import { type RunSummary, type Sample, summarizeRun } from './stats';

type ScenarioName = 'distributed' | 'hot' | 'single';
interface ScenarioConfig {
  name: ScenarioName;
  title: string;
  instances: number;
  wallets: number;
}
const SCENARIOS: Record<ScenarioName, ScenarioConfig> = {
  distributed: { name: 'distributed', title: 'A. Distribuído (3 instâncias, 100 wallets)', instances: 3, wallets: 100 },
  hot: { name: 'hot', title: 'B. Hot wallet (3 instâncias, 1 wallet)', instances: 3, wallets: 1 },
  single: { name: 'single', title: 'C. Base (1 instância, 100 wallets)', instances: 1, wallets: 100 },
};

const { values: args } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'all' },
    duration: { type: 'string', default: '60' },
    warmup: { type: 'string', default: '10' },
    concurrency: { type: 'string', default: '32' },
    wallets: { type: 'string' },
    seed: { type: 'string', default: '20261128' },
    'no-outbox': { type: 'boolean', default: false },
    'drain-timeout': { type: 'string', default: '900' },
  },
  strict: true,
});

const durationS = Number.parseInt(args.duration, 10);
const warmupS = Number.parseInt(args.warmup, 10);
const concurrency = Number.parseInt(args.concurrency, 10);
const seed = Number.parseInt(args.seed, 10);
const drainTimeoutS = Number.parseInt(args['drain-timeout'], 10);
const selected: ScenarioName[] =
  args.scenario === 'all' ? ['distributed', 'hot', 'single'] : [args.scenario as ScenarioName];
for (const name of selected) if (!(name in SCENARIOS)) throw new Error(`cenário desconhecido: ${name} (distributed|hot|single|all)`);

const HINT = 'rode `docker compose -f docker-compose.test.yml up -d --wait`';
const brl = (amount: string) => ({ amount, currency: 'BRL' });

async function checkInfra(): Promise<void> {
  await applyTestEnv();
  try {
    await testDb()`select 1`;
  } catch (error) {
    throw new Error(`PostgreSQL de testes inacessível (${String(error)}); ${HINT}`);
  }
  const sqs = testSqsClient();
  try {
    await sqs.send(new ListQueuesCommand({}));
  } catch (error) {
    throw new Error(`LocalStack de testes inacessível (${String(error)}); ${HINT}`);
  } finally {
    sqs.destroy();
  }
  await getToken('provider-a').catch((error: unknown) => {
    throw new Error(`Keycloak de testes inacessível (${String(error)}); ${HINT}`);
  });
  const migrate = Bun.spawn(['bun', 'scripts/migrate.ts', 'up'], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
  if ((await migrate.exited) !== 0) throw new Error(`migration:up falhou:\n${await new Response(migrate.stderr).text()}`);
}

async function postJson(url: string, body: unknown, token: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

async function createWallets(baseUrl: string, count: number): Promise<LoadWallet[]> {
  const token = await getToken('operator-cli');
  return Promise.all(
    Array.from({ length: count }, async () => {
      const playerId = newId();
      const res = await postJson(`${baseUrl}/wallets`, { playerId, initialBalance: brl(INITIAL_BALANCE) }, token);
      if (res.status !== 201 || res.body === null) throw new Error(`criar wallet: HTTP ${res.status}`);
      return { walletId: res.body['id'] as string, playerId, rounds: [], refundable: [] };
    }),
  );
}

function codeOf(status: number, body: Record<string, unknown> | null): string | undefined {
  if (body === null) return undefined;
  const failure = body['failureCode'];
  if (typeof failure === 'string') return failure;
  const error = body['error'];
  if (typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return status >= 400 ? 'UNKNOWN' : undefined;
}

/** Laço fechado (D5): K usuários virtuais, cada um manda o próximo pedido quando o anterior volta. Sem retry. */
async function drive(apps: RunningApp[], wallets: LoadWallet[], startedAt: number, endAt: number): Promise<Sample[]> {
  const samples: Sample[] = [];
  const rng = createRng(seed);
  let roundSeq = 0;
  let requestSeq = 0;
  const vu = async (index: number) => {
    while (performance.now() < endAt) {
      const wallet = wallets[Math.floor(rng() * wallets.length)] as LoadWallet;
      const app = apps[requestSeq++ % apps.length] as RunningApp;
      const op = planOperation(wallet, rng, () => `round-${index}-${roundSeq++}`);
      const externalTransactionId = `load-${newId()}`;
      const body: Record<string, unknown> = {
        providerId: 'provider-a',
        externalTransactionId,
        playerId: wallet.playerId,
        walletId: wallet.walletId,
        roundId: op.roundId,
        gameId: 'load-game',
        kind: op.kind,
        money: brl(op.amount),
        ...(op.referenceExternalTransactionId === undefined ? {} : { referenceExternalTransactionId: op.referenceExternalTransactionId }),
      };
      const token = await getToken('provider-a');
      const t0 = performance.now();
      let status = 0;
      let code: string | undefined = 'NETWORK';
      try {
        const res = await postJson(`${app.baseUrl}/wagering/transactions`, body, token, {
          'Idempotency-Key': `provider-a:${externalTransactionId}`,
        });
        status = res.status;
        code = codeOf(status, res.body);
      } catch {
        // falha de rede: status 0
      }
      const t1 = performance.now();
      samples.push({ at: t0 - startedAt, latencyMs: t1 - t0, status, code, kind: op.kind });
      recordOutcome(wallet, op, externalTransactionId, status === 201);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, (_, i) => vu(i)));
  return samples;
}

async function outboxPending(since: Date): Promise<number> {
  const [row] = (await testDb()`
    select count(*)::int as pending from outbox_messages where published_at is null and occurred_at >= ${since}
  `) as { pending: number }[];
  return row?.pending ?? 0;
}

/**
 * Espera a outbox da rodada esvaziar (D8). Lag não é erro de correção: a rodada continua válida se não drenar,
 * mas o relatório mostra o backlog e a vazão de publicação. Esperar também evita que o backlog de um cenário
 * contamine o lag do seguinte (a gauge é global).
 */
async function waitOutboxDrained(since: Date, timeoutMs: number): Promise<{ seconds: number | undefined; backlog: number; publishRate: number }> {
  const t0 = performance.now();
  const backlog = await outboxPending(since);
  let pending = backlog;
  while (performance.now() - t0 < timeoutMs) {
    pending = await outboxPending(since);
    if (pending === 0) break;
    await Bun.sleep(500);
  }
  const elapsed = (performance.now() - t0) / 1000;
  return { seconds: pending === 0 ? elapsed : undefined, backlog, publishRate: elapsed > 0 ? (backlog - pending) / elapsed : 0 };
}

interface ValidationResult {
  wallets: number;
  ledgerConsistent: boolean;
  reconciliationConsistent: number;
  problems: string[];
}

async function validate(baseUrl: string, wallets: LoadWallet[]): Promise<ValidationResult> {
  const problems: string[] = [];
  let ledgerConsistent = true;
  try {
    await assertLedgerConsistent(...wallets.map((w) => w.walletId));
  } catch (error) {
    ledgerConsistent = false;
    problems.push(String(error));
  }
  const token = await getToken('operator-cli');
  let reconciliationConsistent = 0;
  for (const w of wallets) {
    const res = await postJson(`${baseUrl}/wallets/${w.walletId}/reconciliation`, {}, token);
    if (res.status === 200 && res.body?.['consistent'] === true) reconciliationConsistent += 1;
    else problems.push(`reconciliação ${w.walletId}: HTTP ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { wallets: wallets.length, ledgerConsistent, reconciliationConsistent, problems };
}

interface ScenarioResult {
  scenario: ScenarioConfig;
  summary: RunSummary;
  server: Record<string, unknown>;
  outbox: { maxLagSeconds: number; maxPending: number; drainSeconds: number | null; backlogAtEnd: number | null; drainPublishRate: number | null };
  validation: ValidationResult;
  valid: boolean;
}

const fmt = (n: number | undefined, digits = 1) => (n === undefined ? 'n/d' : Number.isFinite(n) ? n.toFixed(digits) : '+Inf');

async function runScenario(config: ScenarioConfig): Promise<ScenarioResult> {
  const sqs = testSqsClient();
  const queues = await createScopedQueues(sqs, `load-${config.name}`);
  const outbox = args['no-outbox'] ? 'false' : 'true';
  const apps = await Promise.all(
    Array.from({ length: config.instances }, (_, i) =>
      startApp({
        ...queues.env,
        HTTP_ENABLED: 'true',
        CONSUMER_ENABLED: 'true',
        OUTBOX_ENABLED: outbox,
        PENDING_WORKER_ENABLED: 'true',
        INSTANCE_ID: `load-${config.name}-${i + 1}`,
      }),
    ),
  );
  try {
    const first = apps[0] as RunningApp;
    const wallets = await createWallets(first.baseUrl, Number.parseInt(args.wallets ?? String(config.wallets), 10));
    const urls = apps.map((a) => a.baseUrl);
    const since = new Date();
    console.log(`\n▶ ${config.title}: ${concurrency} usuários virtuais, ${warmupS} s de aquecimento + ${durationS} s medidos`);

    const startedAt = performance.now();
    const warmupEnd = startedAt + warmupS * 1000;
    const endAt = warmupEnd + durationS * 1000;
    const sampler = startGaugeSampler(urls);
    let before: Awaited<ReturnType<typeof snapshotAll>> = [];
    const beforeReady = (async () => {
      await Bun.sleep(warmupS * 1000);
      before = await snapshotAll(urls);
    })();
    const samples = await drive(apps, wallets, startedAt, endAt);
    await beforeReady;
    const after = await snapshotAll(urls);
    const [outboxRow] = (await testDb()`
      select count(*)::int as written, count(published_at)::int as published from outbox_messages where occurred_at >= ${since}
    `) as { written: number; published: number }[];
    const drain = outbox === 'true' ? await waitOutboxDrained(since, drainTimeoutS * 1000) : undefined;
    const drainSeconds = drain?.seconds;
    const gauges = await sampler.stop();

    const summary = summarizeRun(samples, warmupS * 1000, endAt - startedAt);
    const server = {
      lockWaitP99Seconds: histogramDeltaQuantile(before, after, 'wallet_lock_wait_seconds', 0.99),
      lockWaitP50Seconds: histogramDeltaQuantile(before, after, 'wallet_lock_wait_seconds', 0.5),
      lockHoldP99Seconds: histogramDeltaQuantile(before, after, 'wallet_lock_hold_seconds', 0.99),
      processingP99Seconds: histogramDeltaQuantile(before, after, 'wager_processing_duration_seconds', 0.99, (k) => k.includes('source="http"')),
      lockTimeouts: summedDelta(before, after, 'wallet_lock_timeouts_total'),
      uniqueRetries: summedDelta(before, after, 'idempotency_unique_retry_total'),
      idempotencyConflicts: summedDelta(before, after, 'idempotency_conflicts_total'),
      outboxPublishFailures: summedDelta(before, after, 'outbox_publish_failures_total'),
      transactions: seriesDeltas(before, after, 'wager_transactions_total'),
      outboxWritten: outboxRow?.written ?? 0,
      outboxPublished: outboxRow?.published ?? 0,
    };
    const validation = await validate(first.baseUrl, wallets);
    const valid =
      validation.ledgerConsistent &&
      validation.reconciliationConsistent === validation.wallets &&
      summary.byOutcome.conflict === 0;

    console.log(`| métrica | valor |\n|---|---|`);
    console.log(`| operações medidas | ${summary.total} em ${fmt(summary.measuredSeconds)} s |`);
    console.log(`| throughput | ${fmt(summary.throughput)} ops/s |`);
    console.log(`| latência cliente p50 / p95 / p99 / máx. | ${fmt(summary.latency.p50)} / ${fmt(summary.latency.p95)} / ${fmt(summary.latency.p99)} / ${fmt(summary.latency.max)} ms |`);
    console.log(`| taxa de erro (5xx + rede) | ${fmt(summary.errorRate * 100, 2)} % |`);
    console.log(`| respostas | ${Object.entries(summary.byStatusCode).map(([k, v]) => `${k}: ${v}`).join(' · ')} |`);
    console.log(`| lock wait p50 / p99 (servidor, balde) | ≤ ${fmt(server.lockWaitP50Seconds as number | undefined, 3)} / ≤ ${fmt(server.lockWaitP99Seconds as number | undefined, 3)} s |`);
    console.log(`| lock hold p99 (servidor, balde) | ≤ ${fmt(server.lockHoldP99Seconds as number | undefined, 3)} s |`);
    console.log(`| lock timeouts | ${server.lockTimeouts} |`);
    console.log(`| outbox lag máx. / pendentes máx. | ${fmt(gauges.maxLagSeconds)} s / ${gauges.maxPending} |`);
    console.log(`| eventos gravados / publicados (rodada) | ${server.outboxWritten} / ${server.outboxPublished} |`);
    console.log(`| drenagem da outbox depois da carga | backlog ${drain?.backlog ?? 'n/d'} → ${drainSeconds === undefined ? 'não drenou' : `${fmt(drainSeconds)} s`} a ${fmt(drain?.publishRate)} eventos/s |`);
    console.log(`| validação | ledger ${validation.ledgerConsistent ? 'ok' : 'FALHOU'} · reconciliação ${validation.reconciliationConsistent}/${validation.wallets} · 409: ${summary.byOutcome.conflict} → ${valid ? 'VÁLIDA' : 'INVÁLIDA'} |`);
    for (const p of validation.problems.slice(0, 5)) console.log(`  ✗ ${p}`);

    return {
      scenario: config,
      summary,
      server,
      outbox: { ...gauges, drainSeconds: drainSeconds ?? null, backlogAtEnd: drain?.backlog ?? null, drainPublishRate: drain?.publishRate ?? null },
      validation,
      valid,
    };
  } finally {
    await Promise.all(apps.map((a) => a.stop()));
    await deleteRunQueues(sqs, queues);
    sqs.destroy();
  }
}

async function environment(): Promise<Record<string, unknown>> {
  const [pg] = (await testDb()`select version() as version, current_setting('max_connections') as max_connections`) as {
    version: string;
    max_connections: string;
  }[];
  const commit = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD']).stdout.toString().trim();
  return {
    date: new Date().toISOString(),
    commit,
    bun: Bun.version,
    cpu: `${cpus().length}× ${cpus()[0]?.model ?? 'desconhecida'}`,
    memoryGiB: Math.round(totalmem() / 1024 ** 3),
    postgres: pg?.version,
    maxConnections: pg?.max_connections,
    concurrency,
    durationS,
    warmupS,
    seed,
    outbox: !args['no-outbox'],
  };
}

await checkInfra();
const env = await environment();
console.log(`ambiente: ${JSON.stringify(env)}`);
const results: ScenarioResult[] = [];
for (const name of selected) results.push(await runScenario(SCENARIOS[name]));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = `test/load/results/${args.scenario}-${stamp}.json`;
await Bun.write(out, JSON.stringify({ environment: env, results }, null, 2));
console.log(`\nresultado: ${out}`);
await testDb().close();
const invalid = results.filter((r) => !r.valid);
if (invalid.length > 0) {
  console.error(`rodada INVÁLIDA: ${invalid.map((r) => r.scenario.name).join(', ')}`);
  process.exit(1);
}
