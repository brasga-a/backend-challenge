import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, UnauthenticatedError } from '../../../application/errors';
import { headerValue } from '../../../http/http-types';
import { logEvent } from '../../../infrastructure/log';
import { addLogContext } from '../../../infrastructure/log-context';
import { hasAnyRole } from '../application/authorization';
import type { Role } from '../application/principal';
import { TOKEN_VERIFIER, type TokenVerifierPort } from '../application/token-verifier.port';
import { PUBLIC_KEY, ROLES_KEY } from './auth.decorators';
import type { AuthenticatedRequest } from './principal';

const BEARER = /^Bearer ([A-Za-z0-9\-._~+/]+=*)$/;

/**
 * Guard global (spec/05): `@Public()` passa; senão exige `Authorization: Bearer <jwt>` válido (401) e um dos
 * papéis de `@Roles` (403). Rota sem nenhum dos dois decorators → 403: esquecer o decorator nunca abre a rota.
 * O token nunca é logado (design/03, plano do G5 D12).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TOKEN_VERIFIER) private readonly verifier: TokenVerifierPort,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(PUBLIC_KEY, targets) === true) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = headerValue(req, 'authorization');
    if (header === undefined || header.length === 0) throw new UnauthenticatedError('header Authorization ausente');
    const match = BEARER.exec(header);
    if (match === null || match[1] === undefined) throw new UnauthenticatedError('esperado Authorization: Bearer <token>');

    const principal = await this.verifier.verify(match[1]);
    req.principal = principal;
    addLogContext({ providerId: principal.providerId });

    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, targets);
    if (required === undefined || required.length === 0 || !hasAnyRole(principal, required)) {
      logEvent('warn', 'auth.forbidden', {
        reason: 'role',
        subject: principal.subject,
        roles: [...principal.roles],
        providerId: principal.providerId,
        required: required ?? [],
        correlationId: req.correlationId,
      });
      throw new ForbiddenError(required === undefined ? 'rota sem política de acesso' : 'papel insuficiente');
    }
    return true;
  }
}
