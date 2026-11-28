// Ambiente dos testes de integração e concorrência (ADR-008; handoff do G3).
// O `bun --env-file` não sobrescreve variáveis que já existem no shell, então aqui o `.env.test`
// é aplicado POR CIMA de process.env, e as guardas conferem o resultado.
import {
  assertNoMikroOrmEnvOverrides,
  assertTestDatabaseUrl,
  assertTestSqsEndpoint,
} from '../../scripts/lib/test-env-guard';

function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

export async function applyTestEnv(path = '.env.test'): Promise<void> {
  const values = parseEnvFile(await Bun.file(path).text());
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
  assertNoMikroOrmEnvOverrides(process.env);
  assertTestDatabaseUrl(process.env['DATABASE_URL']);
  assertTestSqsEndpoint(process.env['SQS_ENDPOINT']);
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`variável ${name} ausente no ambiente de testes`);
  return value;
}
