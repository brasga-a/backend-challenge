import type { Principal } from './principal';

/** Porta de verificação de token (ADR-006, spec/05). A app só conhece esta interface. */
export interface TokenVerifierPort {
  /**
   * Verifica assinatura e claims e devolve o principal.
   * Lança `UnauthenticatedError` para token ruim (→ 401) e `TokenVerifierUnavailableError` quando as chaves
   * não puderam ser obtidas (→ 503, plano do G5 D2).
   */
  verify(token: string): Promise<Principal>;
}

export const TOKEN_VERIFIER = Symbol('TOKEN_VERIFIER');
