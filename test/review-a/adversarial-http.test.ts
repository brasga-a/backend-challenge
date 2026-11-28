// Revisão independente A (docs/reviews/2026-11-28-revisao-a-falhas.md): testes que TENTAM quebrar o sistema.
// Um teste aqui que "passa" confirma o comportamento observado e descrito no relatório (inclusive falhas):
// as asserções documentam o que o sistema FAZ hoje, com o esperado em comentário.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { bearer } from '../support/auth';
import { newId, testDb } from '../support/db';
import { call, createWalletHttp, submitWager, wagerBody } from '../support/http';

let app: RunningApp;

beforeAll(async () => {
  app = await startApp({ OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

async function rawPost(path: string, body: string, headers: Record<string, string>) {
  const res = await fetch(`${app.baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await bearer('provider-a')), ...headers },
    body,
  });
  const text = await res.text();
  return { status: res.status, text, contentType: res.headers.get('content-type') ?? '' };
}

describe('revisão A — borda HTTP', () => {
  test('JSON malformado no POST /wagering/transactions', async () => {
    const res = await rawPost('/wagering/transactions', '{"providerId": "provider-a",', { 'Idempotency-Key': `k-${newId()}` });
    console.log('[review-a] JSON malformado →', res.status, res.contentType, res.text.slice(0, 200));
    // esperado (spec/03, ADR-010): 400 no envelope { error: { code, retryable, correlationId } }
    expect(res.status).toBe(400);
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      parsed = undefined;
    }
    const envelope = (parsed as { error?: { code?: string; correlationId?: string } } | undefined)?.error;
    console.log('[review-a] envelope presente?', envelope !== undefined);
    expect(envelope?.code).toBe('VALIDATION_ERROR'); // resistiu
  });

  test('corpo JSON enorme (> limite do body parser)', async () => {
    const huge = JSON.stringify({ pad: 'x'.repeat(200_000) });
    const res = await rawPost('/wagering/transactions', huge, { 'Idempotency-Key': `k-${newId()}` });
    console.log('[review-a] corpo grande →', res.status, res.contentType, res.text.slice(0, 200));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  test('Idempotency-Key só com espaços → 400 (resistiu)', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const res = await submitWager(app.baseUrl, wagerBody(w), '   ');
    console.log('[review-a] key "   " →', res.status, res.body);
    // observado: 400 VALIDATION_ERROR pela validação do domínio (trim): o sistema resiste
    expect(res.status).toBe(400);
    await assertLedgerConsistent(w.walletId);
  });

  test('WIN acima do teto do numeric(20,2) → FAILED/500 em vez de rejeição de negócio', async () => {
    const w = await createWalletHttp(app.baseUrl, '9999999999999999.99');
    // 99 créditos máximos levam o saldo para ~1e18: o próximo estoura numeric(20,2) (22003)
    const sql = testDb();
    let last = { status: 0, body: {} as Record<string, unknown> };
    for (let i = 0; i < 101; i++) {
      last = await submitWager(app.baseUrl, wagerBody(w, { kind: 'WIN', money: { amount: '9999999999999999.99', currency: 'BRL' } }));
      if (last.status !== 201) break;
    }
    console.log('[review-a] WIN que estoura o saldo →', last.status, JSON.stringify(last.body));
    // observado: 500 INTERNAL_INVARIANT_VIOLATION + tx FAILED gravada; esperado: 422 com failureCode próprio
    expect(last.status).toBe(500);
    const txId = last.body['transactionId'] as string;
    const [row] = (await sql`select status::text as status, failure_code from wager_transactions where id = ${txId}`) as {
      status: string;
      failure_code: string;
    }[];
    expect(row?.status).toBe('FAILED');
    await assertLedgerConsistent(w.walletId);
  }, 60_000);

  test('ADR-009 "a primeira reversão recebida vence" não vale quando a 2ª chega pelo fluxo principal', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const betExt = `bet-${newId()}`;
    // 1) REFUND chega antes da BET → PENDING_REFERENCE (worker desligado nesta app)
    const refund = await submitWager(app.baseUrl, wagerBody(w, { kind: 'REFUND', referenceExternalTransactionId: betExt }));
    expect(refund.status).toBe(202);
    // 2) a BET chega
    const bet = await submitWager(app.baseUrl, wagerBody(w, { externalTransactionId: betExt }));
    expect(bet.status).toBe(201);
    // 3) um ROLLBACK da mesma BET, recebido DEPOIS do REFUND, é aplicado na hora
    const rollback = await submitWager(app.baseUrl, wagerBody(w, { kind: 'ROLLBACK', referenceExternalTransactionId: betExt }));
    console.log('[review-a] ROLLBACK recebido depois do REFUND pendente →', rollback.status, rollback.body['status']);
    expect(rollback.status).toBe(201); // observado: a 2ª reversão vence
    // 4) worker resolve o REFUND (primeiro recebido) → ALREADY_REVERSED
    const worker = await startApp({ OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', HTTP_ENABLED: 'false' }, { ready: 'stdout' });
    try {
      const sql = testDb();
      const refundId = refund.body['transactionId'] as string;
      let status = 'PENDING_REFERENCE';
      let failure: string | null = null;
      for (let i = 0; i < 40 && status === 'PENDING_REFERENCE'; i++) {
        await sql`update wager_transactions set next_attempt_at = now() where id = ${refundId} and status = 'PENDING_REFERENCE'`;
        await Bun.sleep(500);
        const [row] = (await sql`select status::text as status, failure_code from wager_transactions where id = ${refundId}`) as {
          status: string;
          failure_code: string | null;
        }[];
        status = row?.status ?? status;
        failure = row?.failure_code ?? null;
      }
      console.log('[review-a] REFUND (primeiro recebido) terminou como', status, failure);
      expect(status).toBe('REJECTED');
      expect(failure).toBe('ALREADY_REVERSED');
    } finally {
      await worker.stop();
    }
    await assertLedgerConsistent(w.walletId);
  }, 60_000);

  test('provider-b não consegue apostar em nome de provider-a, mas aposta na wallet de qualquer player', async () => {
    // wallets não têm dono por provider (ADR-006): provider-b move saldo de uma wallet "do" provider-a
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const asA = await submitWager(app.baseUrl, wagerBody(w));
    expect(asA.status).toBe(201);
    const res = await call(
      app.baseUrl,
      'POST',
      '/wagering/transactions',
      wagerBody(w, { providerId: 'provider-b' }),
      { 'Idempotency-Key': `k-${newId()}` },
      'provider-b',
    );
    console.log('[review-a] provider-b debitando wallet usada por provider-a →', res.status, res.body['status']);
    expect(res.status).toBe(201);
    await assertLedgerConsistent(w.walletId);
  });
});
