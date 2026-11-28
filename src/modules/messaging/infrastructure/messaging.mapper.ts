import { InboxMessage } from '../domain/inbox-message';
import { OutboxMessage } from '../domain/outbox-message';
import type { InboxMessageRow, OutboxMessageRow } from './messaging.rows';

export const OutboxMessageMapper = {
  toDomain(row: OutboxMessageRow): OutboxMessage {
    return OutboxMessage.rehydrate({
      id: row.id,
      aggregateId: row.aggregateId,
      eventType: row.eventType,
      payload: row.payload,
      occurredAt: row.occurredAt,
      attempts: row.attempts,
      nextAttemptAt: row.nextAttemptAt,
      publishedAt: row.publishedAt ?? undefined,
      lastError: row.lastError ?? undefined,
    });
  },

  toRow(message: OutboxMessage): OutboxMessageRow {
    const next = message.nextAttemptAt;
    if (next === undefined) throw new Error(`outbox ${message.id} sem nextAttemptAt`);
    return {
      id: message.id,
      aggregateId: message.aggregateId,
      eventType: message.eventType,
      payload: { ...message.payload },
      occurredAt: message.occurredAt,
      attempts: message.attempts,
      nextAttemptAt: next,
      publishedAt: message.publishedAt ?? null,
      lastError: message.lastError ?? null,
    };
  },
};

export const InboxMessageMapper = {
  toDomain(row: InboxMessageRow): InboxMessage {
    return InboxMessage.rehydrate({
      messageId: row.messageId,
      consumerName: row.consumerName,
      payloadHash: row.payloadHash,
      receivedAt: row.receivedAt,
      processedAt: row.processedAt ?? undefined,
    });
  },

  toRow(message: InboxMessage): InboxMessageRow {
    return {
      consumerName: message.consumerName,
      messageId: message.messageId,
      payloadHash: message.payloadHash,
      receivedAt: message.receivedAt,
      processedAt: message.processedAt ?? null,
    };
  },
};
