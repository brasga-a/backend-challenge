import { logEvent } from '../infrastructure/log';

/**
 * Logger do knex (plano do G8, D14; revisão B, B1). O padrão do knex é `console.warn` com a SQL e os valores
 * inline (`Connection Error: Error: select … where key = '…' - write ECONNRESET`), fora do log JSON. Aqui só a
 * causa final (o texto depois do último " - ") sai, num evento estruturado.
 */
export function lastCause(message: unknown): string {
  const text = message instanceof Error ? message.message : String(message);
  const index = text.lastIndexOf(' - ');
  const cause = index >= 0 ? text.slice(index + 3) : text;
  // sem SQL: se o que sobrou ainda parece SQL, fica só o aviso genérico
  return /\b(select|insert|update|delete|set)\b/i.test(cause) ? 'erro de conexão' : cause.slice(0, 200);
}

export const knexLog = {
  warn: (message: unknown): void => logEvent('warn', 'db.driver_warning', { cause: lastCause(message) }),
  error: (message: unknown): void => logEvent('error', 'db.driver_error', { cause: lastCause(message) }),
  deprecate: (method: unknown, alternative: unknown): void =>
    logEvent('warn', 'db.driver_deprecation', { method: String(method), alternative: String(alternative) }),
  debug: (): void => undefined,
};
