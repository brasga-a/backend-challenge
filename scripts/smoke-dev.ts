// Smoke do ambiente de DEV (plano do G7, D15): roteiro de demonstração contra o compose de dev com 3 réplicas.
//
//   docker compose up -d --wait --scale app=3
//   bun run smoke                       # réplicas em localhost:3000-3002
//   bun run smoke --base-port 3100      # se a faixa for outra (APP_PORTS=3100-3102)
//
// Funciona igual em fish e bash (o token é buscado aqui dentro). Cada passo imprime ok/FALHOU; sai com 1 na
// primeira falha. Só fala com as portas publicadas pelo docker-compose.yml; nada de acesso direto ao banco.
// Valores monetários só como string.
import { parseArgs } from 'node:util';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';

const { values: args } = parseArgs({
  options: {
    'base-port': { type: 'string', default: '3000' },
    instances: { type: 'string', default: '3' },
    keycloak: { type: 'string', default: 'http://localhost:8080' },
    sqs: { type: 'string', default: 'http://localhost:4566' },
  },
  strict: true,
});

const basePort = Number.parseInt(args['base-port'], 10);
const apps = Array.from({ length: Number.parseInt(args.instances, 10) }, (_, i) => `http://localhost:${basePort + i}`);
const app = (i: number) => apps[i % apps.length] as string;
const brl = (amount: string) => ({ amount, currency: 'BRL' });
const id = () => Bun.randomUUIDv7();

// secrets de desenvolvimento, iguais a infra/keycloak/realm.json (só ambiente local)
async function token(client: 'provider-a' | 'operator-cli'): Promise<string> {
  const res = await fetch(`${args.keycloak}/realms/wagering/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client, client_secret: `${client}-dev-secret` }),
  });
  if (res.status !== 200) throw new Error(`token de ${client}: HTTP ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

async function call(base: string, method: string, path: string, auth: string | undefined, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(auth === undefined ? {} : { authorization: `Bearer ${auth}` }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { text };
  }
  return { status: res.status, body: parsed };
}

let step = 0;
async function check(title: string, fn: () => Promise<string | undefined>): Promise<void> {
  step += 1;
  try {
    const detail = await fn();
    console.log(`ok      ${String(step).padStart(2)}. ${title}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    console.log(`FALHOU  ${String(step).padStart(2)}. ${title}\n        ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

function expectThat(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function poll<T>(what: string, fn: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const value = await fn();
    if (value !== undefined) return value;
    await Bun.sleep(500);
  }
  throw new Error(`tempo esgotado esperando ${what}`);
}

const wallets: string[] = [];
let provider = '';
let operator = '';

async function createWallet(i: number, amount: string): Promise<{ walletId: string; playerId: string }> {
  const playerId = id();
  const res = await call(app(i), 'POST', '/wallets', operator, { playerId, initialBalance: brl(amount) });
  expectThat(res.status === 201, `POST /wallets → ${res.status} ${JSON.stringify(res.body)}`);
  const walletId = res.body['id'] as string;
  wallets.push(walletId);
  return { walletId, playerId };
}

function wager(w: { walletId: string; playerId: string }, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providerId: 'provider-a',
    externalTransactionId: `smoke-${id()}`,
    playerId: w.playerId,
    walletId: w.walletId,
    roundId: `round-${id()}`,
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: brl('10.00'),
    ...over,
  };
}

const submit = (i: number, body: Record<string, unknown>, key = `provider-a:${String(body['externalTransactionId'])}`) =>
  call(app(i), 'POST', '/wagering/transactions', provider, body, { 'Idempotency-Key': key });

console.log(`smoke do ambiente de dev: ${apps.join(', ')}\n`);

await check(`/health/live e /health/ready 200 nas ${apps.length} réplicas (sem token)`, async () => {
  for (const base of apps) {
    for (const path of ['/health/live', '/health/ready']) {
      const res = await call(base, 'GET', path, undefined);
      expectThat(res.status === 200, `${base}${path} → ${res.status} ${JSON.stringify(res.body)}`);
    }
  }
  return undefined;
});

await check('tokens client_credentials do Keycloak (provider-a, operator-cli)', async () => {
  provider = await token('provider-a');
  operator = await token('operator-cli');
  return undefined;
});

await check('sem token → 401', async () => {
  const res = await call(app(0), 'GET', `/wallets/${id()}`, undefined);
  expectThat(res.status === 401, `esperado 401, veio ${res.status}`);
  return undefined;
});

let main = { walletId: '', playerId: '' };
await check('POST /wallets com 100.00 BRL → 201, versão 1', async () => {
  main = await createWallet(0, '100.00');
  const res = await call(app(1), 'GET', `/wallets/${main.walletId}`, operator);
  expectThat(res.status === 200 && JSON.stringify(res.body['balance']) === JSON.stringify(brl('100.00')), `GET /wallets → ${JSON.stringify(res.body)}`);
  return main.walletId;
});

const bet = wager(main);
let betTxId = '';
await check('BET 10.00 → 201 PROCESSED, saldo 90.00', async () => {
  const res = await submit(1, bet);
  expectThat(res.status === 201 && res.body['status'] === 'PROCESSED', `→ ${res.status} ${JSON.stringify(res.body)}`);
  expectThat(JSON.stringify(res.body['balance']) === JSON.stringify(brl('90.00')), `saldo ${JSON.stringify(res.body['balance'])}`);
  betTxId = res.body['transactionId'] as string;
  return `réplica ${app(1)}`;
});

await check('mesma BET em outra réplica → 200 idempotentReplay:true, mesmo transactionId', async () => {
  const res = await submit(2, bet);
  expectThat(res.status === 200 && res.body['idempotentReplay'] === true && res.body['transactionId'] === betTxId, `→ ${res.status} ${JSON.stringify(res.body)}`);
  return `réplica ${app(2)}`;
});

await check('mesma Idempotency-Key com outro valor → 409 IDEMPOTENCY_CONFLICT', async () => {
  const res = await submit(0, { ...bet, money: brl('11.00') });
  const code = (res.body['error'] as { code?: string } | undefined)?.code;
  expectThat(res.status === 409 && code === 'IDEMPOTENCY_CONFLICT', `→ ${res.status} ${JSON.stringify(res.body)}`);
  return undefined;
});

await check('cenário do README §8: 100.00 e duas BETs de 80.00 em paralelo → uma 201, uma 422 INSUFFICIENT_FUNDS', async () => {
  const w = await createWallet(0, '100.00');
  const replies = await Promise.all([submit(1, wager(w, { money: brl('80.00') })), submit(2, wager(w, { money: brl('80.00') }))]);
  const statuses = replies.map((r) => r.status).sort();
  expectThat(statuses[0] === 201 && statuses[1] === 422, `statuses ${statuses.join(', ')}`);
  const rejected = replies.find((r) => r.status === 422);
  expectThat(rejected?.body['failureCode'] === 'INSUFFICIENT_FUNDS', `failureCode ${String(rejected?.body['failureCode'])}`);
  const res = await call(app(0), 'GET', `/wallets/${w.walletId}`, operator);
  expectThat(JSON.stringify(res.body['balance']) === JSON.stringify(brl('20.00')), `saldo ${JSON.stringify(res.body['balance'])}`);
  return 'saldo final 20.00';
});

await check('REFUND antes da BET → 202 PENDING_REFERENCE; BET chega; worker aplica o REFUND', async () => {
  const w = await createWallet(1, '50.00');
  const roundId = `round-${id()}`;
  const betExt = `smoke-${id()}`;
  const refund = wager(w, { kind: 'REFUND', roundId, referenceExternalTransactionId: betExt, money: brl('5.00') });
  const pending = await submit(0, refund);
  expectThat(pending.status === 202 && pending.body['status'] === 'PENDING_REFERENCE', `REFUND → ${pending.status} ${JSON.stringify(pending.body)}`);
  const placed = await submit(1, wager(w, { externalTransactionId: betExt, roundId, money: brl('5.00') }));
  expectThat(placed.status === 201, `BET → ${placed.status} ${JSON.stringify(placed.body)}`);
  const txId = pending.body['transactionId'] as string;
  await poll('REFUND PROCESSED', async () => {
    const res = await call(app(2), 'GET', `/wagering/transactions/${txId}`, provider);
    return res.body['status'] === 'PROCESSED' ? true : undefined;
  });
  const res = await call(app(0), 'GET', `/wallets/${w.walletId}`, operator);
  expectThat(JSON.stringify(res.body['balance']) === JSON.stringify(brl('50.00')), `saldo ${JSON.stringify(res.body['balance'])}`);
  return 'saldo de volta a 50.00';
});

await check('BET pela fila wager-transactions.fifo → aplicada pelo consumer', async () => {
  const sqs = new SQSClient({ region: 'us-east-1', endpoint: args.sqs, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
  const queueUrl = `${args.sqs}/000000000000/wager-transactions.fifo`;
  const data = wager(main, { money: brl('5.00') });
  const ext = String(data['externalTransactionId']);
  const messageId = `msg-${id()}`;
  const message = {
    messageId,
    type: 'WagerTransactionRequested',
    occurredAt: new Date().toISOString(),
    data: { ...data, idempotencyKey: `provider-a:${ext}` },
  };
  await sqs.send(
    new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: JSON.stringify(message), MessageGroupId: main.walletId, MessageDeduplicationId: messageId }),
  );
  sqs.destroy();
  await poll('transação da fila', async () => {
    const res = await call(app(0), 'GET', `/providers/provider-a/wagering/transactions/${ext}`, provider);
    return res.status === 200 && res.body['status'] === 'PROCESSED' ? true : undefined;
  });
  return `messageId ${messageId}`;
});

await check('POST /wallets/:id/reconciliation em todas as wallets → consistent:true, difference 0.00', async () => {
  for (const walletId of wallets) {
    const res = await call(app(2), 'POST', `/wallets/${walletId}/reconciliation`, operator, {});
    expectThat(res.status === 200 && res.body['consistent'] === true, `${walletId} → ${res.status} ${JSON.stringify(res.body)}`);
    expectThat(JSON.stringify(res.body['difference']) === JSON.stringify(brl('0.00')), `${walletId}: difference ${JSON.stringify(res.body['difference'])}`);
  }
  return `${wallets.length} wallets`;
});

await check('GET /metrics (sem token) em cada réplica', async () => {
  for (const base of apps) {
    const res = await fetch(`${base}/metrics`);
    const text = await res.text();
    expectThat(res.status === 200 && text.includes('wager_transactions_total'), `${base}/metrics → ${res.status}`);
  }
  return undefined;
});

console.log('\nsmoke verde');
