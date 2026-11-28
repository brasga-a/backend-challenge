import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { getToken } from '../support/auth';
import { newId, testDb } from '../support/db';
import { call, createWalletHttp, type JsonResponse, wagerBody, type WalletRef } from '../support/http';
import { requireEnv } from '../support/test-env';

// G5.3: matriz de autorização (ADR-006 Evidence, ARCHITECTURE §11, spec/03) com a app real e tokens reais
// do Keycloak do compose de testes.
let app: RunningApp;
let noJwks: RunningApp;
const sql = testDb();

let wallet: WalletRef;
let txA: { id: string; externalTransactionId: string };

beforeAll(async () => {
  [app, noJwks] = await Promise.all([startApp(), startApp({ AUTH_JWKS_URL: 'http://127.0.0.1:1/realms/wagering/certs' })]);
  wallet = await createWalletHttp(app.baseUrl, '100.00');
  const body = wagerBody(wallet);
  const res = await call(app.baseUrl, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': `key-${newId()}` }, 'provider-a');
  expect(res.status).toBe(201);
  txA = { id: res.body['transactionId'] as string, externalTransactionId: body['externalTransactionId'] as string };
}, 40_000);

afterAll(async () => {
  await Promise.all([app?.stop(), noJwks?.stop()]);
});

const raw = (base: string, method: string, path: string, headers: Record<string, string>, body?: unknown) =>
  call(base, method, path, body, headers, 'none');
const errorCode = (res: JsonResponse) => (res.body['error'] as { code: string; retryable: boolean } | undefined)?.code;
const retryable = (res: JsonResponse) => (res.body['error'] as { retryable: boolean } | undefined)?.retryable;

async function countTx(walletId: string): Promise<number> {
  const rows = (await sql`select count(*)::int as n from wager_transactions where wallet_id = ${walletId}`) as { n: number }[];
  return rows[0]?.n ?? -1;
}

describe('401: sem token ou token inválido', () => {
  const routes: [string, () => string][] = [
    ['POST', () => '/wallets'],
    ['GET', () => `/wallets/${wallet.walletId}`],
    ['GET', () => `/wallets/${wallet.walletId}/ledger`],
    ['POST', () => '/wagering/transactions'],
    ['GET', () => `/wagering/transactions/${txA.id}`],
    ['GET', () => `/providers/provider-a/wagering/transactions/${txA.externalTransactionId}`],
  ];

  test.each(routes)('%s sem Authorization → 401 UNAUTHENTICATED + WWW-Authenticate', async (method, path) => {
    const res = await raw(app.baseUrl, method, path(), {}, method === 'POST' ? {} : undefined);
    expect(res.status).toBe(401);
    expect(errorCode(res)).toBe('UNAUTHENTICATED');
    expect(retryable(res)).toBe(false);
    expect(res.headers.get('www-authenticate')).toStartWith('Bearer');
  });

  test('esquema Basic → 401', async () => {
    const res = await raw(app.baseUrl, 'GET', `/wallets/${wallet.walletId}`, { authorization: 'Basic b3BlcmF0b3I6eA==' });
    expect(res.status).toBe(401);
  });

  test('assinatura adulterada → 401', async () => {
    const token = await getToken('operator-cli');
    const tampered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    const res = await raw(app.baseUrl, 'GET', `/wallets/${wallet.walletId}`, { authorization: `Bearer ${tampered}` });
    expect(res.status).toBe(401);
  });

  test('token de outro emissor com claims de operator → 401', async () => {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const kid = (await exportJWK(publicKey)).n?.slice(0, 8) ?? 'x';
    const forged = await new SignJWT({ realm_access: { roles: ['operator'] } })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuer(requireEnv('AUTH_ISSUER_URL'))
      .setAudience('wagering-api')
      .setSubject('intruso')
      .setExpirationTime('5m')
      .sign(privateKey);
    const res = await raw(app.baseUrl, 'GET', `/wallets/${wallet.walletId}`, { authorization: `Bearer ${forged}` });
    expect(res.status).toBe(401);
  });

  test('health continua aberto', async () => {
    expect((await raw(app.baseUrl, 'GET', '/health/live', {})).status).toBe(200);
    expect((await raw(app.baseUrl, 'GET', '/health/ready', {})).status).toBe(200);
  });
});

describe('403: papel insuficiente ou providerId diferente do token', () => {
  test.each([
    ['POST', '/wallets'],
    ['GET', '/wallets/:id'],
    ['GET', '/wallets/:id/ledger'],
  ])('provider-a em %s %s → 403 FORBIDDEN', async (method, template) => {
    const path = template.replace(':id', wallet.walletId);
    const body = method === 'POST' ? { playerId: newId(), initialBalance: { amount: '1.00', currency: 'BRL' } } : undefined;
    const res = await call(app.baseUrl, method, path, body, {}, 'provider-a');
    expect(res.status).toBe(403);
    expect(errorCode(res)).toBe('FORBIDDEN');
    expect(retryable(res)).toBe(false);
  });

  test('operator não envia aposta → 403', async () => {
    const before = await countTx(wallet.walletId);
    const res = await call(app.baseUrl, 'POST', '/wagering/transactions', wagerBody(wallet), { 'Idempotency-Key': `k-${newId()}` }, 'operator');
    expect(res.status).toBe(403);
    expect(await countTx(wallet.walletId)).toBe(before);
  });

  test('provider-a apostando como provider-b → 403 e nada gravado', async () => {
    const before = await countTx(wallet.walletId);
    const body = wagerBody(wallet, { providerId: 'provider-b' });
    const res = await call(app.baseUrl, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': `k-${newId()}` }, 'provider-a');
    expect(res.status).toBe(403);
    expect(errorCode(res)).toBe('FORBIDDEN');
    expect(await countTx(wallet.walletId)).toBe(before);
    const wallets = (await sql`select balance_amount::text as b from wallets where id = ${wallet.walletId}`) as { b: string }[];
    expect(wallets[0]?.b).toBe('75.00');
  });

  test('corpo inválido de um provider → 400 antes do ownership (D5)', async () => {
    const body = { ...wagerBody(wallet, { providerId: 'provider-b' }), money: { amount: 10, currency: 'BRL' } };
    const res = await call(app.baseUrl, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': `k-${newId()}` }, 'provider-a');
    expect(res.status).toBe(400);
  });

  test('o mesmo corpo inválido sem token → 401 (auth antes da validação)', async () => {
    const res = await raw(app.baseUrl, 'POST', '/wagering/transactions', { 'Idempotency-Key': 'k' }, { lixo: true });
    expect(res.status).toBe(401);
  });
});

describe('200/201: papel certo', () => {
  test('provider-b aposta como ele mesmo: 201 e replay 200', async () => {
    const w = await createWalletHttp(app.baseUrl, '50.00');
    const body = wagerBody(w, { providerId: 'provider-b' });
    const key = `k-${newId()}`;
    const first = await call(app.baseUrl, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': key }, 'provider-b');
    expect(first.status).toBe(201);
    const replay = await call(app.baseUrl, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': key }, 'provider-b');
    expect(replay.status).toBe(200);
    expect(replay.body['idempotentReplay']).toBe(true);
    await assertLedgerConsistent(w.walletId);
  });

  test('provider-a lê a própria transação pelas duas rotas', async () => {
    const byId = await call(app.baseUrl, 'GET', `/wagering/transactions/${txA.id}`, undefined, {}, 'provider-a');
    expect(byId.status).toBe(200);
    expect(byId.body['transactionId']).toBe(txA.id);
    const byExt = await call(app.baseUrl, 'GET', `/providers/provider-a/wagering/transactions/${txA.externalTransactionId}`, undefined, {}, 'provider-a');
    expect(byExt.status).toBe(200);
  });

  test('operator lê transação, wallet e ledger', async () => {
    expect((await call(app.baseUrl, 'GET', `/wagering/transactions/${txA.id}`, undefined, {}, 'operator')).status).toBe(200);
    expect(
      (await call(app.baseUrl, 'GET', `/providers/provider-a/wagering/transactions/${txA.externalTransactionId}`, undefined, {}, 'operator')).status,
    ).toBe(200);
    expect((await call(app.baseUrl, 'GET', `/wallets/${wallet.walletId}`, undefined, {}, 'operator')).status).toBe(200);
    expect((await call(app.baseUrl, 'GET', `/wallets/${wallet.walletId}/ledger`, undefined, {}, 'operator')).status).toBe(200);
  });
});

describe('404: leitura de outro provider não confirma existência (ADR-006, D4)', () => {
  test('provider-b em GET /wagering/transactions/:id do provider-a → 404 igual ao de inexistente', async () => {
    const other = await call(app.baseUrl, 'GET', `/wagering/transactions/${txA.id}`, undefined, {}, 'provider-b');
    const missing = await call(app.baseUrl, 'GET', `/wagering/transactions/${newId()}`, undefined, {}, 'provider-b');
    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(errorCode(other)).toBe('NOT_FOUND');
    expect(errorCode(other)).toBe(errorCode(missing));
  });

  test('provider-b em GET /providers/provider-a/... → 404', async () => {
    const res = await call(app.baseUrl, 'GET', `/providers/provider-a/wagering/transactions/${txA.externalTransactionId}`, undefined, {}, 'provider-b');
    expect(res.status).toBe(404);
    expect(errorCode(res)).toBe('NOT_FOUND');
  });
});

describe('503: chaves do Keycloak inacessíveis (D2)', () => {
  test('token válido numa instância sem JWKS → 503 TRANSIENT_UNAVAILABLE + Retry-After, e o health segue 200', async () => {
    const res = await call(noJwks.baseUrl, 'GET', `/wallets/${wallet.walletId}`, undefined, {}, 'operator');
    expect(res.status).toBe(503);
    expect(errorCode(res)).toBe('TRANSIENT_UNAVAILABLE');
    expect(retryable(res)).toBe(true);
    expect(res.headers.get('retry-after')).toBe('1');
    expect((await raw(noJwks.baseUrl, 'GET', '/health/ready', {})).status).toBe(200);
  });
});

describe('log sem token (design/03, D12)', () => {
  test('nenhum token usado nos testes aparece na saída da app', async () => {
    const tokens = await Promise.all([getToken('provider-a'), getToken('provider-b'), getToken('operator-cli')]);
    const out = app.output() + noJwks.output();
    for (const t of tokens) expect(out.includes(t.split('.')[2] ?? t)).toBe(false);
    expect(app.events('auth.forbidden').length).toBeGreaterThan(0);
  });
});

afterAll(async () => {
  await assertLedgerConsistent(wallet.walletId);
});
