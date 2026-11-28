import type { EntityManager } from '@mikro-orm/postgresql';
import type { InboxRepository } from '../../../application/ports';
import type { InboxMessage } from '../domain/inbox-message';

/**
 * Inbox do consumer (ADR-004 Decision 1): sempre no `em` do callback da transação financeira, depois do lock da
 * wallet. `ON CONFLICT DO NOTHING` em vez de capturar 23505: a PK repetida é o caso normal de redelivery.
 */
export class MikroOrmInboxRepository implements InboxRepository {
  constructor(private readonly em: EntityManager) {}

  async insertIfAbsent(message: InboxMessage): Promise<boolean> {
    const rows = await this.em.execute<{ inserted: number }[]>(
      `insert into inbox_messages (consumer_name, message_id, payload_hash, received_at)
       values (?, ?, ?, ?) on conflict do nothing returning 1 as inserted`,
      [message.consumerName, message.messageId, message.payloadHash, message.receivedAt],
    );
    return rows.length === 1;
  }

  async findHash(consumerName: string, messageId: string): Promise<string | undefined> {
    const rows = await this.em.execute<{ payload_hash: string }[]>(
      'select payload_hash from inbox_messages where consumer_name = ? and message_id = ?',
      [consumerName, messageId],
    );
    return rows[0]?.payload_hash;
  }

  async markProcessed(consumerName: string, messageId: string, at: Date): Promise<void> {
    await this.em.execute('update inbox_messages set processed_at = ? where consumer_name = ? and message_id = ?', [
      at,
      consumerName,
      messageId,
    ]);
  }
}
