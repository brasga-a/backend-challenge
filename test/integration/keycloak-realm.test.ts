import { describe, expect, test } from 'bun:test';
import { getToken, type TestClient } from '../support/auth';
import { requireEnv } from '../support/test-env';

// G5.1: o realm importado pelo Keycloak do compose de testes emite os tokens que a ADR-006 descreve.
// Teste de infraestrutura, sem wallet: dispensado do assertLedgerConsistent.
const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as Record<string, unknown>;

describe('realm wagering no Keycloak', () => {
  test.each([
    ['provider-a', 'provider', 'provider-a'],
    ['provider-b', 'provider', 'provider-b'],
    ['operator-cli', 'operator', undefined],
  ] as [TestClient, string, string | undefined][])('%s: iss, aud, papel e provider_id', async (client, role, providerId) => {
    const claims = claimsOf(await getToken(client));
    expect(claims['iss']).toBe(requireEnv('AUTH_ISSUER_URL'));
    const aud = claims['aud'];
    expect(Array.isArray(aud) ? aud : [aud]).toContain('wagering-api');
    expect((claims['realm_access'] as { roles: string[] }).roles).toContain(role);
    expect(claims['provider_id']).toBe(providerId);
    expect(claims['azp']).toBe(client);
    expect((claims['exp'] as number) - (claims['iat'] as number)).toBe(300);
  });

  test('secret errado não ganha token', async () => {
    const res = await fetch(requireEnv('KEYCLOAK_TOKEN_URL'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'provider-a', client_secret: 'errado' }),
    });
    expect(res.status).toBe(401);
  });

  test('password grant desligado (só máquinas)', async () => {
    const res = await fetch(requireEnv('KEYCLOAK_TOKEN_URL'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'password', client_id: 'provider-a', client_secret: 'provider-a-dev-secret', username: 'x', password: 'y' }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
