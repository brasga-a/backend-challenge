import { Global, Inject, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AUTH_CONFIG } from '../../config/config.module';
import type { AuthConfig } from '../../config/auth-env.schema';
import { describeError, logEvent } from '../../infrastructure/log';
import { TOKEN_VERIFIER } from './application/token-verifier.port';
import { AuthGuard } from './http/auth.guard';
import { KeycloakTokenVerifier } from './infrastructure/keycloak-token-verifier';

/** Auth (ADR-006, spec/05): verificador por JWKS atrás da porta e guard global. */
@Global()
@Module({
  providers: [
    { provide: KeycloakTokenVerifier, inject: [AUTH_CONFIG], useFactory: (config: AuthConfig) => new KeycloakTokenVerifier(config) },
    { provide: TOKEN_VERIFIER, useExisting: KeycloakTokenVerifier },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [TOKEN_VERIFIER],
})
export class AuthModule implements OnApplicationBootstrap {
  constructor(@Inject(KeycloakTokenVerifier) private readonly verifier: KeycloakTokenVerifier) {}

  /** D8: aquece o cache do JWKS sem bloquear o boot; o IdP fora do ar não impede a instância de subir. */
  onApplicationBootstrap(): void {
    this.verifier.warmUp().catch((error: unknown) => {
      logEvent('warn', 'auth.jwks_warmup_failed', { error: describeError(error) });
    });
  }
}
