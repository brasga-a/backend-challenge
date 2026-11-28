import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import { TransientError, UnauthenticatedError } from '../../src/application/errors';
import { KeycloakTokenVerifier, TokenVerifierUnavailableError } from '../../src/modules/auth/infrastructure/keycloak-token-verifier';
import { getToken } from '../support/auth';
import { requireEnv } from '../support/test-env';

// KeycloakTokenVerifier com `jose` de verdade (G5.2). Dois emissores:
// 1) o Keycloak do compose de testes (token real);
// 2) um JWKS servido pelo próprio teste, para assinar tokens válidos com claims ruins (exp, aud, iss, alg).
// Teste de infraestrutura, sem wallet: dispensado do assertLedgerConsistent.

const keycloak = () =>
  new KeycloakTokenVerifier({
    AUTH_ISSUER_URL: requireEnv('AUTH_ISSUER_URL'),
    AUTH_JWKS_URL: requireEnv('AUTH_JWKS_URL'),
    AUTH_AUDIENCE: 'wagering-api',
  });

const ISSUER = 'http://issuer.test/realms/wagering';
let server: ReturnType<typeof Bun.serve>;
let jwksStatus = 200;
let privateKey: CryptoKey;
let publicJwk: JWK;
let local: KeycloakTokenVerifier;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  server = Bun.serve({
    port: 0,
    fetch: () => (jwksStatus === 200 ? Response.json({ keys: [publicJwk] }) : new Response('boom', { status: jwksStatus })),
  });
  local = new KeycloakTokenVerifier({ AUTH_ISSUER_URL: ISSUER, AUTH_JWKS_URL: `http://127.0.0.1:${server.port}/certs`, AUTH_AUDIENCE: 'wagering-api' });
});
afterAll(() => server?.stop(true));

function sign(claims: Record<string, unknown>, o: { iss?: string; aud?: string; exp?: number | string; sub?: string | null; kid?: string } = {}) {
  let jwt = new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: o.kid ?? 'k1' }).setIssuer(o.iss ?? ISSUER).setAudience(o.aud ?? 'wagering-api').setIssuedAt();
  if (o.sub !== null) jwt = jwt.setSubject(o.sub ?? 'svc');
  jwt = jwt.setExpirationTime(o.exp ?? '5m');
  return jwt.sign(privateKey);
}

describe('KeycloakTokenVerifier contra o Keycloak real', () => {
  test.each(['provider-a', 'provider-b'] as const)('token do %s vira principal provider com provider_id', async (client) => {
    const p = await keycloak().verify(await getToken(client));
    expect([...p.roles]).toEqual(['provider']);
    expect(p.providerId).toBe(client);
    expect(p.subject.length).toBeGreaterThan(0);
  });

  test('token do operator-cli vira principal operator sem provider_id', async () => {
    const p = await keycloak().verify(await getToken('operator-cli'));
    expect([...p.roles]).toEqual(['operator']);
    expect(p.providerId).toBeUndefined();
  });

  test('assinatura adulterada → 401', async () => {
    const [h, payload, sig] = (await getToken('provider-a')).split('.');
    const flipped = `${sig?.startsWith('A') ? 'B' : 'A'}${sig?.slice(1)}`;
    await expect(keycloak().verify(`${h}.${payload}.${flipped}`)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('payload trocado (provider_id forjado) com a assinatura original → 401', async () => {
    const [h, payload, sig] = (await getToken('provider-a')).split('.');
    const claims = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as Record<string, unknown>;
    const forged = Buffer.from(JSON.stringify({ ...claims, provider_id: 'provider-b' })).toString('base64url');
    await expect(keycloak().verify(`${h}.${forged}.${sig}`)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('token assinado por outra chave (kid desconhecido) → 401', async () => {
    const token = await sign({ realm_access: { roles: ['operator'] } }, { iss: requireEnv('AUTH_ISSUER_URL'), kid: 'outra' });
    await expect(keycloak().verify(token)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('lixo → 401', async () => {
    await expect(keycloak().verify('nao.e.jwt')).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});

describe('KeycloakTokenVerifier: claims (JWKS do teste)', () => {
  test('token bem assinado e com claims certas passa', async () => {
    const p = await local.verify(await sign({ realm_access: { roles: ['provider'] }, provider_id: 'provider-a' }));
    expect(p.providerId).toBe('provider-a');
  });

  test('expirado há mais que a tolerância de 30 s → 401', async () => {
    const exp = Math.floor(Date.now() / 1000) - 60;
    await expect(local.verify(await sign({}, { exp }))).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('expirado dentro da tolerância de 30 s ainda passa (D7)', async () => {
    const exp = Math.floor(Date.now() / 1000) - 5;
    await expect(local.verify(await sign({}, { exp }))).resolves.toBeDefined();
  });

  test('audience errada → 401', async () => {
    await expect(local.verify(await sign({}, { aud: 'outra-api' }))).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('issuer errado → 401', async () => {
    await expect(local.verify(await sign({}, { iss: 'http://localhost:8080/realms/wagering' }))).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('sem sub → 401', async () => {
    await expect(local.verify(await sign({}, { sub: null }))).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  test('alg HS256 (fora da lista) → 401', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience('wagering-api')
      .setSubject('svc')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('segredo-qualquer-com-32-bytes!!!'));
    await expect(local.verify(token)).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});

describe('KeycloakTokenVerifier: chaves indisponíveis → 503 (D2)', () => {
  test('JWKS respondendo 500 → TokenVerifierUnavailableError (transitório)', async () => {
    jwksStatus = 500;
    try {
      const fresh = new KeycloakTokenVerifier({ AUTH_ISSUER_URL: ISSUER, AUTH_JWKS_URL: `http://127.0.0.1:${server.port}/certs`, AUTH_AUDIENCE: 'wagering-api' });
      const error = await fresh.verify(await sign({})).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TokenVerifierUnavailableError);
      expect(error).toBeInstanceOf(TransientError);
    } finally {
      jwksStatus = 200;
    }
  });

  test('porta fechada → TokenVerifierUnavailableError', async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response('') });
    const port = closed.port;
    closed.stop(true);
    const fresh = new KeycloakTokenVerifier({ AUTH_ISSUER_URL: ISSUER, AUTH_JWKS_URL: `http://127.0.0.1:${port}/certs`, AUTH_AUDIENCE: 'wagering-api' });
    await expect(fresh.verify(await sign({}))).rejects.toBeInstanceOf(TokenVerifierUnavailableError);
  });

  test('token malformado continua 401 mesmo com o JWKS fora (não chega a buscar chaves)', async () => {
    const fresh = new KeycloakTokenVerifier({ AUTH_ISSUER_URL: ISSUER, AUTH_JWKS_URL: 'http://127.0.0.1:1/certs', AUTH_AUDIENCE: 'wagering-api' });
    await expect(fresh.verify('abc')).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});
