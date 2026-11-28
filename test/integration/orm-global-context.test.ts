import { describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';

// Teste T4 da análise da revisão do G1: declarar allowGlobalContext: false não basta, porque o MikroORM
// mescla MIKRO_ORM_* por cima da config. O boot precisa recusar.
// Teste de infraestrutura: não cria wallet, então dispensa assertLedgerConsistent (handoff do G3).
describe('boot com MIKRO_ORM_*', () => {
  test('MIKRO_ORM_ALLOW_GLOBAL_CONTEXT=true impede a app de subir', async () => {
    const app = await startApp({ MIKRO_ORM_ALLOW_GLOBAL_CONTEXT: 'true' }, { waitReady: false });
    const code = await app.proc.exited;
    expect(code).not.toBe(0);
    expect(app.output()).toContain('MIKRO_ORM_ALLOW_GLOBAL_CONTEXT');
  });
});
