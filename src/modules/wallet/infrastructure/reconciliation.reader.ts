import { IsolationLevel } from '@mikro-orm/core';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { ReconciliationReader, ReconciliationSnapshot } from '../../../application/ports';
import { normalizeDatabaseError } from '../../../database/transaction-runner';

const STATEMENT_TIMEOUT = '5s';

interface SnapshotRow {
  wallet_id: string;
  currency: string;
  stored: string;
  version: number;
  calculated: string;
  in_range: boolean;
  entry_count: number;
  first_version: number | null;
  first_kind: string | null;
  first_before: string | null;
  last_version: number | null;
  chain_breaks: number;
  version_gaps: number;
}

/**
 * Uma ida ao banco (design/01 § ReconcileWalletUseCase): wallet + Σ por direção + quebras de cadeia por
 * `LAG(... ) OVER (ORDER BY wallet_version)`. A soma não é convertida para numeric(20,2) (estouraria com 22003):
 * a faixa vira a flag `in_range` (D14); `round(..., 2)` fixa a escala inclusive com wallet vazia (ADR-003 R3).
 */
export const RECONCILIATION_SQL = `
WITH w AS (
  SELECT id, balance_amount, trim(currency) AS currency, version FROM wallets WHERE id = ?
), e AS (
  SELECT l.wallet_version, l.direction, l.amount, l.balance_before, t.kind,
         LAG(l.balance_after)  OVER (ORDER BY l.wallet_version) AS prev_after,
         LAG(l.wallet_version) OVER (ORDER BY l.wallet_version) AS prev_version,
         ROW_NUMBER()          OVER (ORDER BY l.wallet_version) AS rn
    FROM wallet_ledger_entries l
    JOIN wager_transactions t ON t.id = l.transaction_id
   WHERE l.wallet_id = ?
), agg AS (
  SELECT COALESCE(SUM(amount) FILTER (WHERE direction = 'CREDIT'), 0)
       - COALESCE(SUM(amount) FILTER (WHERE direction = 'DEBIT'), 0)             AS net,
         count(*)::int                                                            AS entry_count,
         count(*) FILTER (WHERE rn > 1 AND balance_before <> prev_after)::int     AS chain_breaks,
         count(*) FILTER (WHERE rn > 1 AND wallet_version <> prev_version + 1)::int AS version_gaps,
         MIN(wallet_version)                                                      AS first_version,
         MAX(wallet_version)                                                      AS last_version
    FROM e
)
SELECT w.id AS wallet_id, w.currency, w.balance_amount::text AS stored, w.version,
       CASE WHEN abs(agg.net) < 1e18 THEN round(agg.net, 2)::text ELSE '0.00' END AS calculated,
       abs(agg.net) < 1e18 AS in_range,
       agg.entry_count, agg.chain_breaks, agg.version_gaps, agg.first_version, agg.last_version,
       (SELECT kind::text FROM e WHERE rn = 1)                 AS first_kind,
       (SELECT balance_before::text FROM e WHERE rn = 1)       AS first_before
  FROM w CROSS JOIN agg
`;

export class MikroOrmReconciliationReader implements ReconciliationReader {
  constructor(private readonly orm: MikroORM) {}

  /** `REPEATABLE READ READ ONLY` num fork novo; sem lock (ARCHITECTURE §13). */
  async snapshot(walletId: string): Promise<ReconciliationSnapshot | undefined> {
    try {
      return await this.orm.em.fork().transactional(
        async (em) => {
          await em.execute(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
          return readSnapshot(em, walletId);
        },
        { isolationLevel: IsolationLevel.REPEATABLE_READ, readOnly: true },
      );
    } catch (error) {
      throw normalizeDatabaseError(error);
    }
  }
}

/** A consulta em si, num `em` dado (o teste a roda dentro de uma transação com rollback). */
export async function readSnapshot(em: EntityManager, walletId: string): Promise<ReconciliationSnapshot | undefined> {
  const [row] = (await em.execute(RECONCILIATION_SQL, [walletId, walletId])) as SnapshotRow[];
  if (row === undefined) return undefined;
  return {
    walletId: row.wallet_id,
    currency: row.currency,
    storedAmount: row.stored,
    walletVersion: Number(row.version),
    calculatedAmount: row.calculated,
    aggregateInRange: row.in_range,
    entryCount: Number(row.entry_count),
    firstVersion: row.first_version === null ? null : Number(row.first_version),
    firstKind: row.first_kind,
    firstBalanceBefore: row.first_before,
    lastVersion: row.last_version === null ? null : Number(row.last_version),
    chainBreaks: Number(row.chain_breaks),
    versionGaps: Number(row.version_gaps),
  };
}
