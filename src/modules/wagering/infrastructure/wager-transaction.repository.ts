import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { InvariantViolationError } from '../../../application/errors';
import type { PendingClaim, WagerTransactionRepository } from '../../../application/ports';
import type { WagerTransaction } from '../domain/wager-transaction';
import { WagerTransactionMapper } from './wager-transaction.mapper';
import { WagerTransactionSchema } from './wager-transaction.rows';

export class MikroOrmWagerTransactionRepository implements WagerTransactionRepository {
  constructor(private readonly em: EntityManager) {}

  async findById(id: string): Promise<WagerTransaction | undefined> {
    const row = await this.em.findOne(WagerTransactionSchema, { id }, { refresh: true });
    return row ? WagerTransactionMapper.toDomain(row) : undefined;
  }

  async findByKey(providerId: string, idempotencyKey: string): Promise<WagerTransaction | undefined> {
    const row = await this.em.findOne(WagerTransactionSchema, { providerId, idempotencyKey }, { refresh: true });
    return row ? WagerTransactionMapper.toDomain(row) : undefined;
  }

  async findByExternal(providerId: string, externalTransactionId: string): Promise<WagerTransaction | undefined> {
    const row = await this.em.findOne(WagerTransactionSchema, { providerId, externalTransactionId }, { refresh: true });
    return row ? WagerTransactionMapper.toDomain(row) : undefined;
  }

  async insert(tx: WagerTransaction): Promise<void> {
    await this.em.insert(WagerTransactionSchema, WagerTransactionMapper.toRow(tx));
  }

  async hasProcessedReversal(referenceTransactionId: string): Promise<boolean> {
    const count = await this.em.count(WagerTransactionSchema, {
      referenceTransactionId,
      status: 'PROCESSED',
      kind: { $in: ['REFUND', 'ROLLBACK'] },
    });
    return count > 0;
  }

  async hasProcessedSettlement(referenceTransactionId: string): Promise<boolean> {
    const count = await this.em.count(WagerTransactionSchema, {
      referenceTransactionId,
      status: 'PROCESSED',
      kind: { $in: ['WIN', 'LOSS'] },
    });
    return count > 0;
  }

  async hasActiveSettlement(betId: string): Promise<boolean> {
    const rows = await this.em.execute<{ found: number }[]>(
      `select 1 as found
         from wager_transactions s
        where s.reference_transaction_id = ?
          and s.status = 'PROCESSED'
          and s.kind in ('WIN', 'LOSS')
          and not exists (
            select 1 from wager_transactions r
             where r.reference_transaction_id = s.id
               and r.status = 'PROCESSED'
               and r.kind = 'ROLLBACK')
        limit 1`,
      [betId],
    );
    return rows.length > 0;
  }

  async lockById(id: string): Promise<WagerTransaction | undefined> {
    const row = await this.em.findOne(WagerTransactionSchema, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    return row ? WagerTransactionMapper.toDomain(row) : undefined;
  }

  async lockOlderPendingSiblings(tx: WagerTransaction): Promise<WagerTransaction[]> {
    if (tx.referenceExternalTransactionId === undefined) return [];
    const rows = await this.em.find(
      WagerTransactionSchema,
      {
        status: 'PENDING_REFERENCE',
        providerId: tx.providerId,
        referenceExternalTransactionId: tx.referenceExternalTransactionId,
        walletId: tx.walletId,
        id: { $ne: tx.id },
        $or: [{ createdAt: { $lt: tx.createdAt } }, { createdAt: tx.createdAt, id: { $lt: tx.id } }],
      },
      { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
    );
    return rows.map((row) => WagerTransactionMapper.toDomain(row));
  }

  async updatePending(tx: WagerTransaction): Promise<void> {
    const row = WagerTransactionMapper.toRow(tx);
    const affected = await this.em.nativeUpdate(
      WagerTransactionSchema,
      { id: tx.id, status: 'PENDING_REFERENCE' },
      {
        status: row.status,
        referenceTransactionId: row.referenceTransactionId,
        failureCode: row.failureCode,
        resultBalanceAmount: row.resultBalanceAmount,
        resultBalanceCurrency: row.resultBalanceCurrency,
        attempts: row.attempts,
        nextAttemptAt: row.nextAttemptAt,
        processedAt: row.processedAt,
      },
    );
    if (affected !== 1) {
      throw new InvariantViolationError(`UPDATE da pendência ${tx.id} afetou ${affected} linhas (esperado 1)`);
    }
  }

  async claimDuePending(limit: number, leaseMs: number): Promise<PendingClaim[]> {
    const rows = await this.em.execute<{ id: string; wallet_id: string; next_attempt_at: Date | string }[]>(
      `with due as (
         select id from wager_transactions
          where status = 'PENDING_REFERENCE' and next_attempt_at <= now()
          order by next_attempt_at
          limit ?
          for update skip locked
       )
       update wager_transactions t
          set next_attempt_at = date_trunc('milliseconds', now()) + (? * interval '1 millisecond')
         from due
        where t.id = due.id
       returning t.id, t.wallet_id, t.next_attempt_at`,
      [limit, leaseMs],
    );
    return rows.map((row) => ({ id: row.id, walletId: row.wallet_id, lease: new Date(row.next_attempt_at) }));
  }
}
