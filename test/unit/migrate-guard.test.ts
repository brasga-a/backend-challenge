import { describe, expect, test } from 'bun:test';

// Teste T2 da análise da revisão do G1: a recusa acontece antes de conectar,
// então não precisa de infraestrutura.
const DEV_URL = 'postgres://wagering:wagering@localhost:5432/wagering';
const TEST_URL = 'postgres://wagering:wagering@localhost:55432/wagering_test';

async function runMigrate(command: string, env: Record<string, string>): Promise<{ code: number; stderr: string }> {
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('MIKRO_ORM_')));
  const proc = Bun.spawn(['bun', 'scripts/migrate.ts', command], {
    env: { ...base, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  return { code, stderr };
}

describe('scripts/migrate.ts: guarda do down', () => {
  test('down com NODE_ENV=development e banco de dev é recusado', async () => {
    const r = await runMigrate('down', { NODE_ENV: 'development', DATABASE_URL: DEV_URL });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('DATABASE_URL precisa ser o banco do compose de testes');
  });

  test('down recusa MIKRO_ORM_CLIENT_URL mesmo com DATABASE_URL de testes', async () => {
    const r = await runMigrate('down', { NODE_ENV: 'test', DATABASE_URL: TEST_URL, MIKRO_ORM_CLIENT_URL: DEV_URL });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('MIKRO_ORM_CLIENT_URL');
  });

  test('up no banco de dev não é bloqueado pela guarda (serviço migrate do compose de dev)', async () => {
    // Porta 1 garante falha de conexão rápida, sem depender de haver banco de dev.
    const r = await runMigrate('up', { NODE_ENV: 'development', DATABASE_URL: 'postgres://u:p@localhost:1/wagering' });
    expect(r.stderr).not.toContain('abortado');
  });
});
