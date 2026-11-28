import { describe, expect, test } from 'bun:test';
import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, TransientError, UnauthenticatedError } from '../../src/application/errors';
import type { Principal } from '../../src/modules/auth/application/principal';
import type { TokenVerifierPort } from '../../src/modules/auth/application/token-verifier.port';
import { Public, Roles } from '../../src/modules/auth/http/auth.decorators';
import { AuthGuard } from '../../src/modules/auth/http/auth.guard';
import type { AuthenticatedRequest } from '../../src/modules/auth/http/principal';

// Verificador falso (permitido em test/unit/): o que importa aqui é a decisão do guard.
class FakeVerifier implements TokenVerifierPort {
  calls: string[] = [];
  constructor(private readonly outcome: Principal | Error) {}
  async verify(token: string): Promise<Principal> {
    this.calls.push(token);
    if (this.outcome instanceof Error) throw this.outcome;
    return this.outcome;
  }
}

class Routes {
  @Public() open() {}
  @Roles('operator') operatorOnly() {}
  @Roles('provider', 'operator') reader() {}
  noPolicy() {}
}

function ctx(handler: keyof Routes, req: AuthenticatedRequest): ExecutionContext {
  return {
    getType: () => 'http',
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const operator: Principal = { subject: 'op', roles: new Set(['operator']) };
const providerA: Principal = { subject: 'pa', roles: new Set(['provider']), providerId: 'provider-a' };
const guard = (outcome: Principal | Error) => {
  const verifier = new FakeVerifier(outcome);
  return { verifier, guard: new AuthGuard(new Reflector(), verifier) };
};
const req = (authorization?: string): AuthenticatedRequest => ({ headers: authorization === undefined ? {} : { authorization } });

describe('AuthGuard', () => {
  test('@Public passa sem header e sem chamar o verificador', async () => {
    const { verifier, guard: g } = guard(operator);
    expect(await g.canActivate(ctx('open', req()))).toBe(true);
    expect(verifier.calls).toEqual([]);
  });

  test.each([[undefined], [''], ['Basic dXNlcjpwYXNz'], ['Bearer'], ['Bearer '], ['bearer abc.def.ghi'], ['Bearer a b']])(
    'Authorization %p → 401',
    async (header) => {
      const { verifier, guard: g } = guard(operator);
      await expect(g.canActivate(ctx('operatorOnly', req(header)))).rejects.toBeInstanceOf(UnauthenticatedError);
      expect(verifier.calls).toEqual([]);
    },
  );

  test('token válido com o papel certo passa e anexa o principal', async () => {
    const { verifier, guard: g } = guard(operator);
    const r = req('Bearer abc.def.ghi');
    expect(await g.canActivate(ctx('operatorOnly', r))).toBe(true);
    expect(verifier.calls).toEqual(['abc.def.ghi']);
    expect(r.principal).toBe(operator);
  });

  test('papel errado → 403', async () => {
    await expect(guard(providerA).guard.canActivate(ctx('operatorOnly', req('Bearer t')))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test('qualquer um dos papéis basta', async () => {
    expect(await guard(providerA).guard.canActivate(ctx('reader', req('Bearer t')))).toBe(true);
    expect(await guard(operator).guard.canActivate(ctx('reader', req('Bearer t')))).toBe(true);
  });

  test('rota sem @Roles nem @Public → 403 (fail-closed)', async () => {
    await expect(guard(operator).guard.canActivate(ctx('noPolicy', req('Bearer t')))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test('erro do verificador passa adiante (401 do token, 503 das chaves)', async () => {
    await expect(guard(new UnauthenticatedError('x')).guard.canActivate(ctx('operatorOnly', req('Bearer t')))).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    await expect(guard(new TransientError('jwks')).guard.canActivate(ctx('operatorOnly', req('Bearer t')))).rejects.toBeInstanceOf(
      TransientError,
    );
  });

  test('contexto que não é HTTP não passa pelo guard', async () => {
    const c = { getType: () => 'rpc' } as unknown as ExecutionContext;
    expect(await guard(operator).guard.canActivate(c)).toBe(true);
  });
});
