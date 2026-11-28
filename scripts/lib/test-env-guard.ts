// Guarda única do ambiente de testes (ADR-008 R2; revisão do G1, P5/B1).
// Sem dependência de framework: usada por scripts/migrate.ts, scripts/test-schema.ts e pelo preload dos testes.
// Fica em scripts/ (e não em test/) porque o Dockerfile não copia test/ e o serviço `migrate` do compose de dev
// importa o migrate.ts (plano do G3, D1).

export const TEST_DATABASE_NAME = 'wagering_test';
export const TEST_DATABASE_PORT = '55432';
export const TEST_SQS_PORT = '14566';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export class TestEnvGuardError extends Error {
  constructor(message: string) {
    super(`${message}; abortado`);
    this.name = 'TestEnvGuardError';
  }
}

/** URL sem credenciais, para mensagens de erro (nunca imprime a senha). */
function redact(url: URL): string {
  return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ''}${url.pathname}`;
}

function parse(raw: string | undefined, what: string): URL {
  if (raw === undefined || raw.trim() === '') {
    throw new TestEnvGuardError(`${what} não definida`);
  }
  try {
    return new URL(raw);
  } catch {
    throw new TestEnvGuardError(`${what} não é uma URL válida`);
  }
}

/** Aceita só o banco do compose de testes: host local, porta 55432 e nome exato `wagering_test`. */
export function assertTestDatabaseUrl(raw: string | undefined): URL {
  const url = parse(raw, 'DATABASE_URL');
  const ok =
    (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
    LOCAL_HOSTS.has(url.hostname) &&
    url.port === TEST_DATABASE_PORT &&
    url.pathname === `/${TEST_DATABASE_NAME}`;
  if (!ok) {
    throw new TestEnvGuardError(
      `DATABASE_URL precisa ser o banco do compose de testes (localhost:${TEST_DATABASE_PORT}/${TEST_DATABASE_NAME}), recebido ${redact(url)}`,
    );
  }
  return url;
}

/** Aceita só o LocalStack do compose de testes (host local, porta 14566). */
export function assertTestSqsEndpoint(raw: string | undefined): URL {
  const url = parse(raw, 'SQS_ENDPOINT');
  if (!LOCAL_HOSTS.has(url.hostname) || url.port !== TEST_SQS_PORT) {
    throw new TestEnvGuardError(
      `SQS_ENDPOINT precisa ser o LocalStack do compose de testes (localhost:${TEST_SQS_PORT}), recebido ${redact(url)}`,
    );
  }
  return url;
}

/**
 * O MikroORM mescla variáveis MIKRO_ORM_* por cima das opções passadas (e lê o `.env` sozinho),
 * então elas poderiam trocar o banco por trás da guarda de URL.
 */
export function assertNoMikroOrmEnvOverrides(env: Record<string, string | undefined>): void {
  const keys = Object.keys(env).filter((key) => key.startsWith('MIKRO_ORM_'));
  if (keys.length > 0) {
    throw new TestEnvGuardError(`variáveis MIKRO_ORM_* não são permitidas (${keys.sort().join(', ')})`);
  }
}

/** O mínimo de uma conexão para perguntar o banco efetivo (a do MikroORM serve). */
export interface SqlExecutor {
  execute(sql: string): Promise<unknown>;
}

/** Defesa que não depende de parsear URL: pergunta ao próprio PostgreSQL em qual banco está. */
export async function assertEffectiveTestDatabase(connection: SqlExecutor): Promise<void> {
  const rows = (await connection.execute('select current_database() as name')) as Array<{ name?: unknown }>;
  const name = rows[0]?.name;
  if (name !== TEST_DATABASE_NAME) {
    throw new TestEnvGuardError(`banco efetivo é ${JSON.stringify(name)}, esperado ${TEST_DATABASE_NAME}`);
  }
}
