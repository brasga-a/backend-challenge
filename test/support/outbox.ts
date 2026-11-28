import { testDb } from './db';

/**
 * Isola a outbox para um teste de publisher: empurra para o futuro as pendências que não são das wallets/txs do
 * teste (lixo de outros arquivos) e devolve a função que as libera de novo. Só mexe em `next_attempt_at`.
 */
export async function isolateOutbox(aggregateIds: string[]): Promise<() => Promise<void>> {
  const sql = testDb();
  const parked = (await sql`
    update outbox_messages set next_attempt_at = now() + interval '1 hour'
     where published_at is null and not (aggregate_id in ${sql(aggregateIds)})
     returning id
  `) as { id: string }[];
  return async () => {
    if (parked.length === 0) return;
    await sql`update outbox_messages set next_attempt_at = now() where id in ${sql(parked.map((p) => p.id))} and published_at is null`;
  };
}

export async function pendingOutbox(aggregateIds: string[]): Promise<{ id: string; attempts: number }[]> {
  const sql = testDb();
  return (await sql`
    select id, attempts from outbox_messages where published_at is null and aggregate_id in ${sql(aggregateIds)}
  `) as { id: string; attempts: number }[];
}

export async function outboxIds(aggregateIds: string[]): Promise<string[]> {
  const sql = testDb();
  return ((await sql`select id from outbox_messages where aggregate_id in ${sql(aggregateIds)}`) as { id: string }[]).map((r) => r.id);
}
