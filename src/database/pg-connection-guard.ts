/**
 * Proteções do driver `pg` contra partição de rede (revisão B, G2; plano do G8, D4–D5).
 *
 * O `statement_timeout` e o `lock_timeout` são do servidor: se os bytes param de chegar, nenhum dos dois dispara
 * e o cliente esperaria para sempre. O `query_timeout` do `pg` limita a espera do lado do cliente, mas não fecha a
 * conexão: o knex a devolveria ao pool ainda presa à resposta que nunca vem. Aqui, quando o `pg` desiste por
 * `Query read timeout`, o socket é destruído; o `pg` emite `end`, o knex marca a conexão como descartada e o
 * pool cria outra. O `ROLLBACK` que o knex tenta em seguida falha na hora em vez de esperar mais 5 s.
 */

/** Espera máxima do cliente por uma resposta: acima do `statement_timeout` de 10 s da outbox (ADR-005). */
export const CLIENT_QUERY_TIMEOUT_MS = 12_000;
/** Keepalive TCP: detecta a conexão morta mesmo sem query em curso. */
export const KEEPALIVE_INITIAL_DELAY_MS = 10_000;

const READ_TIMEOUT_MESSAGE = 'Query read timeout';

type QueryCallback = (error: unknown, result?: unknown) => void;

/** Forma mínima do `pg.Client` que o knex entrega ao `afterCreate`. */
export interface PgClientLike {
  query: (...args: unknown[]) => unknown;
  connection?: { stream?: { destroy: (error?: Error) => void } };
}

function isReadTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === READ_TIMEOUT_MESSAGE;
}

/** Envolve `client.query` (forma com callback, a que o knex usa) para destruir o socket no timeout de leitura. */
export function destroyOnReadTimeout(client: PgClientLike): void {
  const original = client.query.bind(client);
  client.query = (...args: unknown[]): unknown => {
    const last = args[args.length - 1];
    if (typeof last === 'function') {
      const callback = last as QueryCallback;
      args[args.length - 1] = (error: unknown, result?: unknown) => {
        if (isReadTimeout(error)) client.connection?.stream?.destroy();
        callback(error, result);
      };
    }
    return original(...args);
  };
}

/** `pool.afterCreate` do knex/tarn. */
export function afterCreateConnection(connection: unknown, done: (error: Error | null, connection: unknown) => void): void {
  if (typeof connection === 'object' && connection !== null && typeof (connection as PgClientLike).query === 'function') {
    destroyOnReadTimeout(connection as PgClientLike);
  }
  done(null, connection);
}
