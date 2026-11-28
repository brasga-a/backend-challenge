import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { authHeaders } from '../support/auth';
import { newDbConnection, newId, testDb } from '../support/db';

// G3.8: a API de verdade (Bun.spawn da app), contra o PostgreSQL do compose de testes.
let app: RunningApp;
let faulty: RunningApp;
beforeAll(async () => {
  [app, faulty] = await Promise.all([startApp(), startApp({ FAULT_INJECT: 'fail_before_commit' })]);
}, 40_000);
afterAll(async () => {
  await Promise.all([app?.stop(), faulty?.stop()]);
});

const sql = testDb();

interface Json {
  [key: string]: unknown;
}

async function call(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    // G5: token real do Keycloak (provider do corpo no POST de aposta, operator no resto)
    headers: { 'content-type': 'application/json', ...(await authHeaders(method, path, body)), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Json };
}

async function createWallet(amount = '100.00'): Promise<{ walletId: string; playerId: string }> {
  const playerId = newId();
  const res = await call(app.baseUrl, 'POST', '/wallets', { playerId, initialBalance: { amount, currency: 'BRL' } });
  expect(res.status).toBe(201);
  return { walletId: res.body['id'] as string, playerId };
}

function bet(w: { walletId: string; playerId: string }, o: Json = {}): Json {
  return {
    providerId: 'provider-a',
    externalTransactionId: `ext-${newId()}`,
    playerId: w.playerId,
    walletId: w.walletId,
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: { amount: '25.00', currency: 'BRL' },
    ...o,
  };
}

/** `key: null` omite o header (undefined usaria o padrão). */
const submit = (body: unknown, key: string | null = `key-${newId()}`, base = app.baseUrl, extra: Record<string, string> = {}) =>
  call(base, 'POST', '/wagering/transactions', body, key === null ? extra : { 'Idempotency-Key': key, ...extra });

async function count(table: 'wager_transactions' | 'wallet_ledger_entries', walletId: string): Promise<number> {
  const rows = (await sql.unsafe(`select count(*)::int as n from ${table} where wallet_id = $1`, [walletId])) as { n: number }[];
  return rows[0]?.n ?? -1;
}
async function balance(walletId: string): Promise<string> {
  const rows = (await sql`select balance_amount::text as a from wallets where id = ${walletId}`) as { a: string }[];
  return rows[0]?.a ?? '';
}

describe('API HTTP (spec/03, ADR-010)', () => {
  test('wallet: POST 201, GET 200, ledger paginado; X-Correlation-Id ecoado ou gerado', async () => {
    const playerId = newId();
    const created = await call(
      app.baseUrl,
      'POST',
      '/wallets',
      { playerId, initialBalance: { amount: '10.00', currency: 'BRL' } },
      { 'X-Correlation-Id': 'corr-wallet-1' },
    );
    expect(created.status).toBe(201);
    expect(created.headers.get('x-correlation-id')).toBe('corr-wallet-1');
    expect(created.body).toEqual({ id: expect.any(String), playerId, balance: { amount: '10.00', currency: 'BRL' }, version: 1 });
    const id = created.body['id'] as string;

    const got = await call(app.baseUrl, 'GET', `/wallets/${id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get('x-correlation-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(got.body).toMatchObject({ id, playerId, version: 1, balance: { amount: '10.00', currency: 'BRL' } });

    const ledger = await call(app.baseUrl, 'GET', `/wallets/${id}/ledger?limit=1`);
    expect(ledger.status).toBe(200);
    expect(ledger.body['nextCursor']).toBeNull();
    expect((ledger.body['items'] as Json[])[0]).toMatchObject({ walletVersion: 1, direction: 'CREDIT', money: { amount: '10.00', currency: 'BRL' } });

    const dup = await call(app.baseUrl, 'POST', '/wallets', { playerId, initialBalance: { amount: '0.00', currency: 'BRL' } });
    expect(dup.status).toBe(409);
    expect(dup.body['error']).toMatchObject({ code: 'WALLET_ALREADY_EXISTS', retryable: false });

    expect((await call(app.baseUrl, 'GET', `/wallets/${newId()}`)).status).toBe(404);
    expect((await call(app.baseUrl, 'GET', '/wallets/nao-e-uuid')).status).toBe(400);
    expect((await call(app.baseUrl, 'GET', `/wallets/${id}/ledger?limit=0`)).status).toBe(400);
    expect((await call(app.baseUrl, 'GET', `/wallets/${id}/ledger?cursor=lixo!`)).status).toBe(400);
    await assertLedgerConsistent(id);
  });

  test('BET nova 201 → replay 200 com o mesmo transactionId e saldo; GETs da transação', async () => {
    const w = await createWallet();
    const body = bet(w);
    const key = `key-${newId()}`;
    const first = await submit(body, key);
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      transactionId: expect.any(String),
      status: 'PROCESSED',
      failureCode: null,
      balance: { amount: '75.00', currency: 'BRL' },
      idempotentReplay: false,
    });
    const replay = await submit(body, key);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ ...first.body, idempotentReplay: true });

    const byId = await call(app.baseUrl, 'GET', `/wagering/transactions/${first.body['transactionId'] as string}`);
    expect(byId.status).toBe(200);
    expect(byId.body).toMatchObject({ status: 'PROCESSED', kind: 'BET', attempts: 0, failureCode: null });
    const byExt = await call(app.baseUrl, 'GET', `/providers/provider-a/wagering/transactions/${body['externalTransactionId'] as string}`);
    expect(byExt.body['transactionId']).toBe(first.body['transactionId']);
    expect((await call(app.baseUrl, 'GET', `/providers/provider-a/wagering/transactions/nao-existe`)).status).toBe(404);
    await assertLedgerConsistent(w.walletId);
  });

  test('FAULT_INJECT=fail_before_commit: erro e NADA persiste (tx, ledger, outbox); saldo igual (INV-M03)', async () => {
    const w = await createWallet();
    const body = bet(w);
    const res = await submit(body, `key-${newId()}`, faulty.baseUrl);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(res.body['error']).toMatchObject({ retryable: true });
    expect(await count('wager_transactions', w.walletId)).toBe(1); // só a OPENING
    expect(await count('wallet_ledger_entries', w.walletId)).toBe(1);
    const rows = (await sql`select count(*)::int as n from outbox_messages where payload->'data'->>'externalTransactionId' = ${body['externalTransactionId'] as string}`) as {
      n: number;
    }[];
    expect(rows[0]?.n).toBe(0);
    expect(await balance(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  });

  test('409 IDEMPOTENCY_CONFLICT: mesma key com payload diferente; mesmo externalId com outra key', async () => {
    const w = await createWallet();
    const body = bet(w);
    const key = `key-${newId()}`;
    expect((await submit(body, key)).status).toBe(201);
    const changed = await submit({ ...body, money: { amount: '26.00', currency: 'BRL' } }, key);
    expect(changed.status).toBe(409);
    expect(changed.body['error']).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', retryable: false });
    const otherKey = await submit(body, `key-${newId()}`);
    expect(otherKey.status).toBe(409);
    expect(await balance(w.walletId)).toBe('75.00');
    await assertLedgerConsistent(w.walletId);
  });

  test('saldo insuficiente: 422 nova e 422 replay com idempotentReplay=true', async () => {
    const w = await createWallet('10.00');
    const body = bet(w, { money: { amount: '10.01', currency: 'BRL' } });
    const key = `key-${newId()}`;
    const first = await submit(body, key);
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({ status: 'REJECTED', failureCode: 'INSUFFICIENT_FUNDS', balance: { amount: '10.00', currency: 'BRL' }, idempotentReplay: false });
    const replay = await submit(body, key);
    expect(replay.status).toBe(422);
    expect(replay.body).toEqual({ ...first.body, idempotentReplay: true });
    await assertLedgerConsistent(w.walletId);
  });

  test('WALLET_NOT_FOUND → 422 com envelope e sem transactionId', async () => {
    const res = await submit(bet({ walletId: newId(), playerId: newId() }));
    expect(res.status).toBe(422);
    expect(res.body['transactionId']).toBeUndefined();
    expect(res.body['error']).toMatchObject({ code: 'WALLET_NOT_FOUND', retryable: false });
    const w = await createWallet('1.00');
    await assertLedgerConsistent(w.walletId);
  });

  test('400 com o código certo: campo extra, amount 25.5, amount number, sem header, OPENING, JSON inválido', async () => {
    const w = await createWallet();
    const cases: [unknown, string | null, string][] = [
      [{ ...bet(w), extra: 1 }, `key-${newId()}`, 'VALIDATION_ERROR'],
      [bet(w, { money: { amount: '25.5', currency: 'BRL' } }), `key-${newId()}`, 'INVALID_MONEY'],
      [bet(w, { money: { amount: 25, currency: 'BRL' } }), `key-${newId()}`, 'INVALID_MONEY'],
      [bet(w), null, 'IDEMPOTENCY_KEY_REQUIRED'],
      [bet(w), '', 'IDEMPOTENCY_KEY_REQUIRED'],
      [bet(w), 'k'.repeat(201), 'VALIDATION_ERROR'],
      [bet(w, { kind: 'OPENING' }), `key-${newId()}`, 'KIND_NOT_ALLOWED'],
      [bet(w, { kind: 'REFUND' }), `key-${newId()}`, 'VALIDATION_ERROR'], // REFUND sem referência
      ['{"nao":', `key-${newId()}`, 'VALIDATION_ERROR'],
    ];
    for (const [body, key, code] of cases) {
      const res = await submit(body, key, app.baseUrl, { 'X-Correlation-Id': 'corr-400' });
      expect({ status: res.status, code: (res.body['error'] as Json | undefined)?.['code'] }).toEqual({ status: 400, code });
      expect((res.body['error'] as Json)['correlationId']).toBe('corr-400');
    }
    expect(await count('wager_transactions', w.walletId)).toBe(1);
    await assertLedgerConsistent(w.walletId);
  });

  test('lock_timeout: wallet presa noutra conexão → 503 LOCK_TIMEOUT com Retry-After (ADR-001)', async () => {
    const w = await createWallet();
    const holder = newDbConnection();
    let release: () => void = () => undefined;
    const released = new Promise<void>((r) => {
      release = r;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((r) => {
      locked = r;
    });
    const holding = holder.begin(async (tx) => {
      await tx`select id from wallets where id = ${w.walletId} for update`;
      locked();
      await released;
    });
    try {
      await isLocked;
      const started = performance.now();
      const res = await submit(bet(w));
      const elapsed = performance.now() - started;
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('1');
      expect(res.body['error']).toMatchObject({ code: 'LOCK_TIMEOUT', retryable: true });
      expect(elapsed).toBeGreaterThan(1_800);
      expect(elapsed).toBeLessThan(4_000);
    } finally {
      release();
      await holding;
      await holder.close();
    }
    expect(await count('wager_transactions', w.walletId)).toBe(1);
    await assertLedgerConsistent(w.walletId);
  }, 15_000);

  test('violação de invariante (trigger forçado) → 500 INTERNAL_INVARIANT_VIOLATION e transação FAILED, saldo intacto', async () => {
    const w = await createWallet();
    const suffix = newId().replaceAll('-', '');
    const fn = `test_force_invariant_${suffix}`;
    await sql.unsafe(`create function ${fn}() returns trigger language plpgsql as $$
      begin
        if new.wallet_id = '${w.walletId}'::uuid then raise exception 'invariante forçada pelo teste'; end if;
        return new;
      end $$`);
    await sql.unsafe(`create trigger trg_${suffix} before insert on wallet_ledger_entries for each row execute function ${fn}()`);
    try {
      const body = bet(w);
      const key = `key-${newId()}`;
      const res = await submit(body, key);
      expect(res.status).toBe(500);
      expect(res.body['error']).toMatchObject({ code: 'INTERNAL_INVARIANT_VIOLATION', retryable: false });
      expect(res.body['transactionId']).toEqual(expect.any(String));
      const rows = (await sql`select status, failure_code from wager_transactions where id = ${res.body['transactionId'] as string}`) as Json[];
      expect(rows[0]).toEqual({ status: 'FAILED', failure_code: 'INTERNAL_INVARIANT_VIOLATION' });
      expect(await balance(w.walletId)).toBe('100.00');
      const replay = await submit(body, key);
      expect(replay.status).toBe(500);
      expect(replay.body).toMatchObject({ transactionId: res.body['transactionId'], idempotentReplay: true });
    } finally {
      await sql.unsafe(`drop trigger trg_${suffix} on wallet_ledger_entries`);
      await sql.unsafe(`drop function ${fn}()`);
    }
    await assertLedgerConsistent(w.walletId);
  });

  test('REFUND antes da BET → 202 PENDING_REFERENCE com balance null', async () => {
    const w = await createWallet();
    const res = await submit(bet(w, { kind: 'REFUND', referenceExternalTransactionId: `bet-futura-${newId()}` }));
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'PENDING_REFERENCE', balance: null, failureCode: null, idempotentReplay: false });
    expect(await balance(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  });
});
