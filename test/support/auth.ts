// Tokens reais do Keycloak do compose de testes (spec/05; plano do G5, D10). Client credentials, cache por
// client até 30 s antes do `exp`. Secrets fixos de desenvolvimento, iguais aos de infra/keycloak/realm.json.
import { requireEnv } from './test-env';

export type TestClient = 'provider-a' | 'provider-b' | 'operator-cli';
/** `none` = sem header Authorization. */
export type Identity = TestClient | 'operator' | 'none';

export const CLIENT_SECRETS: Record<TestClient, string> = {
  'provider-a': 'provider-a-dev-secret',
  'provider-b': 'provider-b-dev-secret',
  'operator-cli': 'operator-cli-dev-secret',
};

const cache = new Map<TestClient, { token: string; expiresAt: number }>();

export async function getToken(client: TestClient): Promise<string> {
  const hit = cache.get(client);
  if (hit && hit.expiresAt - 30_000 > Date.now()) return hit.token;
  const res = await fetch(requireEnv('KEYCLOAK_TOKEN_URL'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client, client_secret: CLIENT_SECRETS[client] }),
  });
  if (res.status !== 200) throw new Error(`token do Keycloak para ${client}: HTTP ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  cache.set(client, { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1_000 });
  return body.access_token;
}

export async function bearer(identity: Identity): Promise<Record<string, string>> {
  if (identity === 'none') return {};
  const client: TestClient = identity === 'operator' ? 'operator-cli' : identity;
  return { authorization: `Bearer ${await getToken(client)}` };
}

/**
 * Identidade padrão dos testes que não são de auth: o POST de aposta vai com o token do provider do corpo
 * (ownership, ADR-006); todo o resto (wallets, ledger, leituras) com `operator`.
 */
export function defaultIdentity(method: string, path: string, body: unknown): Identity {
  if (method === 'POST' && path.startsWith('/wagering/transactions')) {
    const providerId = typeof body === 'object' && body !== null ? (body as { providerId?: unknown }).providerId : undefined;
    return providerId === 'provider-b' ? 'provider-b' : 'provider-a';
  }
  return 'operator';
}

/** Headers de auth padrão para uma chamada (ver `defaultIdentity`), ou da identidade pedida. */
export function authHeaders(method: string, path: string, body: unknown, as?: Identity): Promise<Record<string, string>> {
  return bearer(as ?? defaultIdentity(method, path, body));
}
