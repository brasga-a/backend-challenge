import { describe, expect, test } from 'bun:test';

// Plano do G5, D6 (parte barata da ADR-006 R4): o realm versionado é conferido sem subir o Keycloak.
interface Mapper {
  protocolMapper: string;
  config: Record<string, string>;
}
interface Client {
  clientId: string;
  publicClient: boolean;
  serviceAccountsEnabled: boolean;
  standardFlowEnabled: boolean;
  implicitFlowEnabled: boolean;
  directAccessGrantsEnabled: boolean;
  attributes?: Record<string, string>;
  protocolMappers?: Mapper[];
}
interface Realm {
  realm: string;
  roles: { realm: { name: string }[] };
  clients: Client[];
  users: { username: string; serviceAccountClientId?: string; realmRoles?: string[] }[];
}

const realm = (await Bun.file('infra/keycloak/realm.json').json()) as Realm;
const rolesOf = (clientId: string) => realm.users.find((u) => u.serviceAccountClientId === clientId)?.realmRoles ?? [];
const mapper = (c: Client, type: string) => (c.protocolMappers ?? []).filter((m) => m.protocolMapper === type);

describe('infra/keycloak/realm.json', () => {
  test('realm wagering com os papéis provider e operator', () => {
    expect(realm.realm).toBe('wagering');
    expect(realm.roles.realm.map((r) => r.name).sort()).toEqual(['operator', 'provider']);
  });

  test('os três clients M2M existem', () => {
    expect(realm.clients.map((c) => c.clientId).sort()).toEqual(['operator-cli', 'provider-a', 'provider-b']);
  });

  test.each(['provider-a', 'provider-b', 'operator-cli'])('%s: só client credentials, confidencial, token de 300 s', (clientId) => {
    const c = realm.clients.find((x) => x.clientId === clientId);
    expect(c).toBeDefined();
    if (!c) return;
    expect(c.publicClient).toBe(false);
    expect(c.serviceAccountsEnabled).toBe(true);
    expect(c.standardFlowEnabled).toBe(false);
    expect(c.implicitFlowEnabled).toBe(false);
    expect(c.directAccessGrantsEnabled).toBe(false);
    expect(c.attributes?.['access.token.lifespan']).toBe('300');
    const audience = mapper(c, 'oidc-audience-mapper');
    expect(audience).toHaveLength(1);
    expect(audience[0]?.config['included.custom.audience']).toBe('wagering-api');
    expect(audience[0]?.config['access.token.claim']).toBe('true');
  });

  test('todo client com papel provider tem provider_id = clientId (string, no access token)', () => {
    const providers = realm.clients.filter((c) => rolesOf(c.clientId).includes('provider'));
    expect(providers.map((c) => c.clientId).sort()).toEqual(['provider-a', 'provider-b']);
    for (const c of providers) {
      const claims = mapper(c, 'oidc-hardcoded-claim-mapper').filter((m) => m.config['claim.name'] === 'provider_id');
      expect(claims).toHaveLength(1);
      expect(claims[0]?.config['claim.value']).toBe(c.clientId);
      expect(claims[0]?.config['jsonType.label']).toBe('String');
      expect(claims[0]?.config['access.token.claim']).toBe('true');
    }
  });

  test('operator-cli tem só o papel operator e nenhum provider_id', () => {
    const c = realm.clients.find((x) => x.clientId === 'operator-cli');
    expect(rolesOf('operator-cli')).toEqual(['operator']);
    expect(c && mapper(c, 'oidc-hardcoded-claim-mapper')).toEqual([]);
  });

  test('nenhum client acumula provider e operator', () => {
    for (const c of realm.clients) {
      const roles = rolesOf(c.clientId);
      expect(roles.includes('provider') && roles.includes('operator')).toBe(false);
    }
  });
});
