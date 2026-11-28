import type { EntityManager } from '@mikro-orm/postgresql';
import type { WagerTransactionRepository } from '../../../application/ports';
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
}
