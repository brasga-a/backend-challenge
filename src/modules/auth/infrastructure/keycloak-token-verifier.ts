import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { TransientError, UnauthenticatedError } from '../../../application/errors';
import type { AuthConfig } from '../../../config/auth-env.schema';
import { principalFromClaims, type Principal } from '../application/principal';
import type { TokenVerifierPort } from '../application/token-verifier.port';

/** Chaves do IdP inacessíveis: 503 retryable, nunca 401 (ADR-006 R3 promovida no plano do G5, D2). */
export class TokenVerifierUnavailableError extends TransientError {
  constructor(cause: unknown) {
    super('não foi possível obter as chaves do provedor de identidade', cause);
  }
}

/** Erros do `jose` que dizem respeito ao **token** (→ 401). Qualquer outro é falha ao obter as chaves (→ 503). */
const TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

/** Parâmetros do JWKS remoto (plano do G5, D8). */
export const JWKS_OPTIONS = { timeoutDuration: 2_000, cooldownDuration: 30_000, cacheMaxAge: 600_000 } as const;

/**
 * Valida o JWT localmente (ADR-006): assinatura RS256 pelas chaves do JWKS (cache local), `iss`, `aud`, `exp`
 * (D7: `clockTolerance` 30 s). Nenhuma chamada ao Keycloak por request depois que as chaves estão em cache.
 */
export class KeycloakTokenVerifier implements TokenVerifierPort {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(private readonly config: AuthConfig) {
    this.jwks = createRemoteJWKSet(new URL(config.AUTH_JWKS_URL), JWKS_OPTIONS);
  }

  /** Busca as chaves em segundo plano no boot (D8). Falha só vira log: o 1º request responde 503. */
  async warmUp(): Promise<void> {
    await this.jwks.reload();
  }

  async verify(token: string): Promise<Principal> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.config.AUTH_ISSUER_URL,
        audience: this.config.AUTH_AUDIENCE,
        algorithms: ['RS256'],
        clockTolerance: 30,
        requiredClaims: ['exp', 'sub'],
      });
      return principalFromClaims(payload as Record<string, unknown>);
    } catch (error) {
      if (TOKEN_ERRORS.some((type) => error instanceof type)) {
        throw new UnauthenticatedError('token inválido ou expirado', error);
      }
      throw new TokenVerifierUnavailableError(error);
    }
  }
}
