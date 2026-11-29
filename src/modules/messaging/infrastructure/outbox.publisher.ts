import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { MikroORM } from '@mikro-orm/postgresql';
import { describeError, logEvent } from '../../../infrastructure/log';
import { type BackgroundWorker, PollingLoop } from '../../../infrastructure/workers/worker';
import type { Clock } from '../../../shared/ports';
import {
  type BatchSendResult,
  type BatchSettlement,
  type EventBatchSender,
  OUTBOX_BATCH_SIZE,
  type OutboxStore,
  publishOnce,
} from '../application/outbox-publishing';
import { OutboxMessage } from '../domain/outbox-message';

interface OutboxDbRow {
  id: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown> | string;
  // `em.execute` devolve timestamptz como string (o MikroORM desliga o parser de datas do driver)
  occurred_at: Date | string;
  attempts: number;
  next_attempt_at: Date | string;
  last_error: string | null;
}

/**
 * Lote da outbox numa transação curta (ADR-005 Decision 1), no pool próprio do publisher:
 * `statement_timeout` e `idle_in_transaction_session_timeout` de 10 s, `FOR UPDATE SKIP LOCKED`, `now()` do banco.
 */
export class MikroOrmOutboxStore implements OutboxStore {
  constructor(private readonly orm: MikroORM) {}

  async withDueBatch(limit: number, work: (messages: OutboxMessage[]) => Promise<BatchSettlement>): Promise<number> {
    return this.orm.em.fork().transactional(async (em) => {
      await em.execute(`SET LOCAL statement_timeout = '10s'`);
      await em.execute(`SET LOCAL idle_in_transaction_session_timeout = '10s'`);
      const rows = await em.execute<OutboxDbRow[]>(
        `select id, aggregate_id, event_type, payload, occurred_at, attempts, next_attempt_at, last_error
           from outbox_messages
          where published_at is null and next_attempt_at <= now()
          order by occurred_at
          limit ?
          for update skip locked`,
        [limit],
      );
      if (rows.length === 0) return 0;
      const messages = rows.map((row) =>
        OutboxMessage.rehydrate({
          id: row.id,
          aggregateId: row.aggregate_id,
          eventType: row.event_type,
          payload: typeof row.payload === 'string' ? (JSON.parse(row.payload) as Record<string, unknown>) : row.payload,
          occurredAt: new Date(row.occurred_at),
          attempts: row.attempts,
          nextAttemptAt: new Date(row.next_attempt_at),
          lastError: row.last_error ?? undefined,
        }),
      );
      const settlement = await work(messages);
      if (settlement.published.length > 0) {
        await em.execute('update outbox_messages set published_at = now() where id in (?) and published_at is null', [
          settlement.published,
        ]);
      }
      for (const m of settlement.retried) {
        await em.execute('update outbox_messages set attempts = ?, next_attempt_at = ?, last_error = ? where id = ?', [
          m.attempts,
          m.nextAttemptAt ?? new Date(),
          m.lastError ?? null,
          m.id,
        ]);
      }
      return rows.length;
    });
  }
}

/** `SendMessageBatch` para `wagering-events.fifo` (ADR-005 Decision 2; spec/04). */
export class SqsEventBatchSender implements EventBatchSender {
  constructor(
    private readonly sqs: SQSClient,
    private readonly queueUrl: () => string,
  ) {}

  async sendBatch(messages: OutboxMessage[]): Promise<BatchSendResult> {
    const entryIds = messages.map((_, i) => `e${i}`);
    try {
      const response = await this.sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: this.queueUrl(),
          Entries: messages.map((m, i) => ({
            Id: entryIds[i],
            MessageBody: JSON.stringify(m.payload),
            MessageGroupId: m.aggregateId,
            MessageDeduplicationId: m.id,
            MessageAttributes: { eventType: { DataType: 'String', StringValue: m.eventType } },
          })),
        }),
      );
      const byEntry = new Map(entryIds.map((entry, i) => [entry, messages[i]?.id]));
      const successful = (response.Successful ?? []).map((s) => byEntry.get(s.Id ?? '')).filter((id): id is string => id !== undefined);
      const failed = (response.Failed ?? []).flatMap((f) => {
        const id = byEntry.get(f.Id ?? '');
        return id === undefined ? [] : [{ id, code: f.Code ?? 'Unknown', message: f.Message ?? '' }];
      });
      return { type: 'RESPONSE', successful, failed };
    } catch (error) {
      return { type: 'ERROR', error: describeError(error) };
    }
  }
}

export interface OutboxPublisherOptions {
  crashAfterPublishBeforeMark: boolean;
  resolveQueueUrl: () => Promise<string>;
  /** Entradas que falharam neste ciclo (`outbox_publish_failures_total`, design/03). */
  onPublishFailed?: (count: number) => void;
  /**
   * Laços concorrentes nesta instância (ADR-012 passo 3). Cada um faz seu claim com `SKIP LOCKED`, então não pegam
   * as mesmas linhas; cada um segura uma conexão do pool do publisher durante o lote. Padrão 1.
   */
  lanes?: number;
}

/**
 * OutboxPublisher (ADR-005; design/02): única peça que publica eventos (INV-M01). Roda em toda instância;
 * sem espera depois de lote cheio (ADR-012), 200 ms depois de lote incompleto, 1 s quando a outbox está vazia.
 */
export class OutboxPublisher implements BackgroundWorker {
  readonly name = 'outbox-publisher';
  private readonly loops: PollingLoop[];
  private queueUrl: string | undefined;

  constructor(
    private readonly store: OutboxStore,
    sqs: SQSClient,
    private readonly clock: Clock,
    private readonly options: OutboxPublisherOptions,
  ) {
    const sender = new SqsEventBatchSender(sqs, () => {
      if (this.queueUrl === undefined) throw new Error('fila de eventos não resolvida');
      return this.queueUrl;
    });
    const lanes = Math.max(1, options.lanes ?? 1);
    const makeLoop = (lane: number) => new PollingLoop(
      async () => {
        let failures = 0;
        const claimed = await publishOnce(this.store, sender, this.clock, {
          afterSend: (messages) => {
            if (this.options.crashAfterPublishBeforeMark) {
              logEvent('warn', 'fault.crash_after_publish_before_mark', { eventIds: messages.map((m) => m.id) });
              process.kill(process.pid, 'SIGKILL');
            }
          },
          published: (eventIds) => {
            for (const eventId of eventIds) logEvent('info', 'outbox.published', { eventId });
          },
          failed: (messages) => {
            failures += messages.length;
            this.options.onPublishFailed?.(messages.length);
            for (const m of messages) logEvent('warn', 'outbox.publish_failed', { eventId: m.id, attempts: m.attempts, error: m.lastError });
          },
        });
        // lote cheio e todo publicado: há backlog, o próximo ciclo começa sem espera (ADR-012 passo 1). Com falha
        // (SQS fora), mantém os 200 ms para não varrer o backlog marcando tentativas
        if (claimed >= OUTBOX_BATCH_SIZE && failures === 0) return 'more';
        return claimed > 0;
      },
      200,
      1_000,
      (error) => logEvent('error', 'outbox.cycle_failed', { error: describeError(error), lane }),
      lanes === 1 ? this.name : `${this.name}#${lane}`,
    );
    this.loops = Array.from({ length: lanes }, (_, lane) => makeLoop(lane));
  }

  async start(): Promise<void> {
    this.queueUrl = await this.options.resolveQueueUrl();
    for (const loop of this.loops) loop.start();
  }

  async stop(): Promise<void> {
    await Promise.all(this.loops.map((loop) => loop.stop()));
  }
}
