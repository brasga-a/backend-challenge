import { ForbiddenError } from '../../../application/errors';
import type { Principal, Role } from './principal';

/** O principal tem pelo menos um dos papéis pedidos? (spec/05 `@Roles`). */
export function hasAnyRole(principal: Principal, required: readonly Role[]): boolean {
  return required.some((role) => principal.roles.has(role));
}

/**
 * `POST /wagering/transactions` (ADR-006, spec/05): só o papel `provider`, e `token.provider_id` precisa ser
 * igual ao `providerId` do corpo. Fail-closed: `provider` sem `provider_id` → 403. Chamado depois da validação
 * do corpo (plano do G5, D5).
 */
export function assertActsAsProvider(principal: Principal, providerId: string): void {
  if (!principal.roles.has('provider') || principal.providerId === undefined) {
    throw new ForbiddenError('token sem papel provider ou sem provider_id');
  }
  if (principal.providerId !== providerId) {
    throw new ForbiddenError('providerId do corpo diferente do provider_id do token');
  }
}

/** Escopo de leitura de transações (ADR-006, política de leitura): operator lê tudo; provider só o próprio. */
export type ReadScope = { kind: 'all' } | { kind: 'provider'; providerId: string };

export function readScopeOf(principal: Principal): ReadScope {
  if (principal.roles.has('operator')) return { kind: 'all' };
  if (principal.roles.has('provider') && principal.providerId !== undefined) {
    return { kind: 'provider', providerId: principal.providerId };
  }
  throw new ForbiddenError('token sem papel de leitura');
}
