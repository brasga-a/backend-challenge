/**
 * Quem está chamando, já verificado (spec/05). Os chamadores são máquinas (client credentials, ADR-006):
 * `subject` é o service account do client no Keycloak.
 */
export type Role = 'provider' | 'operator';

export interface Principal {
  subject: string;
  roles: ReadonlySet<Role>;
  /** Só para o papel `provider`, vindo da claim `provider_id` (string não vazia; senão indefinido). */
  providerId?: string;
}

const KNOWN_ROLES: ReadonlySet<string> = new Set<Role>(['provider', 'operator']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Monta o principal a partir das claims de um token **já verificado**. Puro, sem `jose`: papéis vêm de
 * `realm_access.roles` (papéis desconhecidos são ignorados); `provider_id` só vale se for string não vazia,
 * para o guard poder falhar fechado (ADR-006, plano do G5 D6).
 */
export function principalFromClaims(claims: Record<string, unknown>): Principal {
  const subject = typeof claims['sub'] === 'string' ? claims['sub'] : '';
  const roles = new Set<Role>();
  const realmAccess = claims['realm_access'];
  if (isRecord(realmAccess) && Array.isArray(realmAccess['roles'])) {
    for (const role of realmAccess['roles']) {
      if (typeof role === 'string' && KNOWN_ROLES.has(role)) roles.add(role as Role);
    }
  }
  const rawProviderId = claims['provider_id'];
  const providerId = typeof rawProviderId === 'string' && rawProviderId.length > 0 ? rawProviderId : undefined;
  return providerId === undefined ? { subject, roles } : { subject, roles, providerId };
}
