import { InvariantViolationError } from '../../../application/errors';
import type { HttpRequest } from '../../../http/http-types';
import type { Principal } from '../application/principal';

/** O `AuthGuard` anexa o principal verificado ao request. */
export interface AuthenticatedRequest extends HttpRequest {
  principal?: Principal;
}

export function principalOf(req: HttpRequest): Principal {
  const principal = (req as AuthenticatedRequest).principal;
  // rota protegida sem principal = guard não rodou: bug, nunca acesso liberado
  if (principal === undefined) throw new InvariantViolationError('rota protegida sem principal verificado');
  return principal;
}
