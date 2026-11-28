import { describe, expect, test } from 'bun:test';
import { ForbiddenError, UnauthenticatedError } from '../../src/application/errors';
import { mapError } from '../../src/http/error-envelope';
import { TokenVerifierUnavailableError } from '../../src/modules/auth/infrastructure/keycloak-token-verifier';

// spec/03 + plano do G5 (D1, D2): 401 UNAUTHENTICATED, 403 FORBIDDEN, chaves do IdP fora → 503 retryable.
describe('envelope de erro da auth', () => {
  test('401 UNAUTHENTICATED, não retryable', () => {
    expect(mapError(new UnauthenticatedError('x'))).toEqual({ status: 401, code: 'UNAUTHENTICATED', message: 'x', retryable: false });
  });

  test('403 FORBIDDEN, não retryable', () => {
    expect(mapError(new ForbiddenError('y'))).toEqual({ status: 403, code: 'FORBIDDEN', message: 'y', retryable: false });
  });

  test('JWKS indisponível → 503 TRANSIENT_UNAVAILABLE, retryable', () => {
    const mapped = mapError(new TokenVerifierUnavailableError(new Error('ECONNREFUSED')));
    expect(mapped.status).toBe(503);
    expect(mapped.code).toBe('TRANSIENT_UNAVAILABLE');
    expect(mapped.retryable).toBe(true);
  });
});
