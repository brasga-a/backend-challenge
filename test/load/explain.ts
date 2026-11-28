// EXPLAIN das consultas da outbox com o backlog que estiver no banco de testes (plano do G7, D16; ADR-005 R7).
// Uso: bun run test:load --scenario distributed --duration 20 --no-outbox   (gera backlog sem publicar)
//      bun --env-file=.env.test test/load/explain.ts
// Só lê: a consulta do publisher roda numa transação com ROLLBACK, e o FOR UPDATE é solto no fim.
import { testDb } from '../support/db';
import { applyTestEnv } from '../support/test-env';

await applyTestEnv();
const sql = testDb();

const [backlog] = (await sql`select count(*)::int as pending from outbox_messages where published_at is null`) as { pending: number }[];
console.log(`outbox pendente: ${backlog?.pending ?? 0} linhas\n`);

const queries: Record<string, string> = {
  // outbox.publisher.ts (withDueBatch)
  publisher: `select id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, last_error
                from outbox_messages
               where published_at is null and next_attempt_at <= now()
               order by occurred_at
               limit 10
               for update skip locked`,
  // metrics-sampler.ts (gauges da outbox)
  sampler: `select count(*) as pending, coalesce(extract(epoch from now() - min(occurred_at)), 0) as lag_seconds
              from outbox_messages
             where published_at is null`,
};

class Rollback extends Error {
  constructor(readonly plan: { 'QUERY PLAN': string }[]) {
    super('rollback');
  }
}

for (const [name, query] of Object.entries(queries)) {
  let plan: { 'QUERY PLAN': string }[] = [];
  try {
    await sql.begin(async (tx) => {
      // lança de propósito: o begin faz ROLLBACK e solta o FOR UPDATE
      throw new Rollback((await tx.unsafe(`explain (analyze, buffers, format text) ${query}`)) as { 'QUERY PLAN': string }[]);
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
    plan = error.plan;
  }
  console.log(`--- ${name} ---`);
  for (const row of plan) console.log(row['QUERY PLAN']);
  console.log('');
}
await sql.close();
