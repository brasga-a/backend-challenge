import { describe, expect, test } from 'bun:test';
import { authEnvSchema } from '../../src/config/auth-env.schema';

// spec/05; plano do G5, D11: issuer e JWKS obrigatórios, sem variável para desligar a auth.
describe('env da auth', () => {
  const ok = {
    AUTH_ISSUER_URL: 'http://localhost:18080/realms/wagering',
    AUTH_JWKS_URL: 'http://localhost:18080/realms/wagering/protocol/openid-connect/certs',
  };

  test('audience padrão wagering-api', () => {
    expect(authEnvSchema.parse(ok).AUTH_AUDIENCE).toBe('wagering-api');
  });

  test('sem issuer ou sem JWKS, o boot é recusado', () => {
    expect(authEnvSchema.safeParse({ AUTH_JWKS_URL: ok.AUTH_JWKS_URL }).success).toBe(false);
    expect(authEnvSchema.safeParse({ AUTH_ISSUER_URL: ok.AUTH_ISSUER_URL }).success).toBe(false);
  });

  test('URL inválida é recusada', () => {
    expect(authEnvSchema.safeParse({ ...ok, AUTH_JWKS_URL: 'keycloak' }).success).toBe(false);
  });

  test('audience vazia é recusada', () => {
    expect(authEnvSchema.safeParse({ ...ok, AUTH_AUDIENCE: '' }).success).toBe(false);
  });
});
