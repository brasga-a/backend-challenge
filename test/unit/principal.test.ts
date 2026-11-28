import { describe, expect, test } from 'bun:test';
import { ForbiddenError } from '../../src/application/errors';
import { assertActsAsProvider, hasAnyRole, readScopeOf } from '../../src/modules/auth/application/authorization';
import { type Principal, principalFromClaims } from '../../src/modules/auth/application/principal';

const provider = (providerId?: string): Principal =>
  providerId === undefined ? { subject: 's', roles: new Set(['provider']) } : { subject: 's', roles: new Set(['provider']), providerId };
const operator: Principal = { subject: 'o', roles: new Set(['operator']) };

describe('principalFromClaims', () => {
  test('papéis de realm_access e provider_id', () => {
    const p = principalFromClaims({ sub: 'abc', realm_access: { roles: ['provider', 'offline_access'] }, provider_id: 'provider-a' });
    expect(p.subject).toBe('abc');
    expect([...p.roles]).toEqual(['provider']);
    expect(p.providerId).toBe('provider-a');
  });

  test.each([[''], [42], [null], [['provider-a']], [undefined]])('provider_id %p não vale (fail-closed)', (value) => {
    expect(principalFromClaims({ sub: 'x', realm_access: { roles: ['provider'] }, provider_id: value }).providerId).toBeUndefined();
  });

  test('sem realm_access, ou roles que não são lista, nenhum papel', () => {
    expect(principalFromClaims({ sub: 'x' }).roles.size).toBe(0);
    expect(principalFromClaims({ sub: 'x', realm_access: { roles: 'operator' } }).roles.size).toBe(0);
    expect(principalFromClaims({ sub: 'x', realm_access: [] }).roles.size).toBe(0);
  });

  test('papéis desconhecidos e não-string são ignorados', () => {
    expect([...principalFromClaims({ realm_access: { roles: ['admin', 7, 'operator'] } }).roles]).toEqual(['operator']);
  });
});

describe('autorização (ADR-006)', () => {
  test('hasAnyRole basta um dos papéis', () => {
    expect(hasAnyRole(operator, ['provider', 'operator'])).toBe(true);
    expect(hasAnyRole(operator, ['provider'])).toBe(false);
    expect(hasAnyRole(operator, [])).toBe(false);
  });

  test('provider só aposta como ele mesmo', () => {
    expect(() => assertActsAsProvider(provider('provider-a'), 'provider-a')).not.toThrow();
    expect(() => assertActsAsProvider(provider('provider-a'), 'provider-b')).toThrow(ForbiddenError);
  });

  test('provider sem provider_id e operator não apostam', () => {
    expect(() => assertActsAsProvider(provider(), 'provider-a')).toThrow(ForbiddenError);
    expect(() => assertActsAsProvider(operator, 'provider-a')).toThrow(ForbiddenError);
  });

  test('escopo de leitura: operator tudo, provider só o próprio, provider sem claim → 403', () => {
    expect(readScopeOf(operator)).toEqual({ kind: 'all' });
    expect(readScopeOf(provider('provider-b'))).toEqual({ kind: 'provider', providerId: 'provider-b' });
    expect(() => readScopeOf(provider())).toThrow(ForbiddenError);
    expect(() => readScopeOf({ subject: 'x', roles: new Set() })).toThrow(ForbiddenError);
  });
});
