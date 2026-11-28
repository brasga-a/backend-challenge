import { expect } from 'bun:test';
import { authHeaders, type Identity } from './auth';
import { newId } from './db';

/** Cliente HTTP mínimo dos testes de API/concorrência (corpo sempre JSON). */
export interface JsonResponse {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

/**
 * `as` escolhe a identidade (token real do Keycloak, G5); sem `as`, a identidade padrão de `defaultIdentity`.
 * Headers explícitos (inclusive `authorization`) vencem.
 */
export async function call(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  as?: Identity,
): Promise<JsonResponse> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(await authHeaders(method, path, body, as)), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Record<string, unknown> };
}

export interface WalletRef {
  walletId: string;
  playerId: string;
}

export async function createWalletHttp(base: string, amount: string, currency = 'BRL'): Promise<WalletRef> {
  const playerId = newId();
  const res = await call(base, 'POST', '/wallets', { playerId, initialBalance: { amount, currency } });
  expect(res.status).toBe(201);
  return { walletId: res.body['id'] as string, playerId };
}

export function wagerBody(w: WalletRef, o: Record<string, unknown> = {}): Record<string, unknown> {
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

export function submitWager(base: string, body: unknown, key: string = `key-${newId()}`): Promise<JsonResponse> {
  return call(base, 'POST', '/wagering/transactions', body, { 'Idempotency-Key': key });
}

/** Contagem de 503 reenviados, para o relatório do teste. */
export const transientRetries = { count: 0 };

/**
 * Como um provedor que segue o contrato (ADR-010): 503 é retryable, então reenvia a **mesma** operação com a
 * **mesma** Idempotency-Key depois do `Retry-After`. Qualquer outro status é a resposta final.
 */
export async function submitWagerRetrying(
  base: string,
  body: unknown,
  key: string = `key-${newId()}`,
  maxAttempts = 10,
): Promise<JsonResponse> {
  for (let attempt = 1; ; attempt++) {
    const res = await submitWager(base, body, key);
    if (res.status !== 503 || attempt >= maxAttempts) return res;
    transientRetries.count += 1;
    const after = Number.parseInt(res.headers.get('retry-after') ?? '1', 10);
    await Bun.sleep(after * 1_000);
  }
}
