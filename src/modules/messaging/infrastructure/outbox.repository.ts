import type { EntityManager } from '@mikro-orm/postgresql';
import type { OutboxRepository } from '../../../application/ports';
import type { OutboxMessage } from '../domain/outbox-message';
import { OutboxMessageMapper } from './messaging.mapper';
import { OutboxMessageSchema } from './messaging.rows';

/** Só grava (G3.5): a publicação é do OutboxPublisher, no G4 (ADR-005; INV-M01). */
export class MikroOrmOutboxRepository implements OutboxRepository {
  constructor(private readonly em: EntityManager) {}

  async insertMany(messages: OutboxMessage[]): Promise<void> {
    if (messages.length === 0) return;
    await this.em.insertMany(
      OutboxMessageSchema,
      messages.map((m) => OutboxMessageMapper.toRow(m)),
    );
  }
}
