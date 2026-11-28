import type { Clock } from '../../../shared/ports';
import type { OutboxMessage } from '../domain/outbox-message';

/** Resultado de um `SendMessageBatch`, por entrada (ADR-005 Decision 3). */
export type BatchSendResult =
  | { type: 'RESPONSE'; successful: string[]; failed: { id: string; code: string; message: string }[] }
  | { type: 'ERROR'; error: string };

/** Porta do SQS para o publisher: uma chamada por lote; ids = `OutboxMessage.id` (= eventId). */
export interface EventBatchSender {
  sendBatch(messages: OutboxMessage[]): Promise<BatchSendResult>;
}

export interface BatchSettlement {
  published: string[];
  retried: OutboxMessage[];
}

/** Lote travado (`FOR UPDATE SKIP LOCKED`) numa transação que fica aberta enquanto `work` roda. */
export interface OutboxStore {
  withDueBatch(limit: number, work: (messages: OutboxMessage[]) => Promise<BatchSettlement>): Promise<number>;
}

/**
 * Função pura (ADR-005 Decision 3): `Successful` → publicado; `Failed` → `scheduleRetry` com `Code: Message`;
 * exceção na chamada (timeout, rede) → resultado ambíguo, TODAS reagendadas e republicadas com o mesmo eventId.
 * Uma entrada que não aparece em nenhuma das listas também é reagendada (nunca marcada sem confirmação).
 */
export function settleBatch(messages: OutboxMessage[], result: BatchSendResult, now: Date): BatchSettlement {
  if (result.type === 'ERROR') {
    for (const m of messages) m.scheduleRetry(now, result.error);
    return { published: [], retried: [...messages] };
  }
  const ok = new Set(result.successful);
  const failures = new Map(result.failed.map((f) => [f.id, `${f.code}: ${f.message}`]));
  const published: string[] = [];
  const retried: OutboxMessage[] = [];
  for (const m of messages) {
    if (ok.has(m.id)) {
      published.push(m.id);
    } else {
      m.scheduleRetry(now, failures.get(m.id) ?? 'sem confirmação no SendMessageBatch');
      retried.push(m);
    }
  }
  return { published, retried };
}

export interface PublishCycleHooks {
  /** `FAULT_INJECT=crash_after_publish_before_mark`: depois do envio, antes de marcar. */
  afterSend?(messages: OutboxMessage[], result: BatchSendResult): void;
  published?(eventIds: string[]): void;
  failed?(messages: OutboxMessage[]): void;
}

export const OUTBOX_BATCH_SIZE = 10;

/** Um ciclo do OutboxPublisher (design/02): devolve quantas linhas o lote tinha. */
export async function publishOnce(
  store: OutboxStore,
  sender: EventBatchSender,
  clock: Clock,
  hooks: PublishCycleHooks = {},
): Promise<number> {
  return store.withDueBatch(OUTBOX_BATCH_SIZE, async (messages) => {
    const result = await sender.sendBatch(messages);
    hooks.afterSend?.(messages, result);
    const settlement = settleBatch(messages, result, clock.now());
    if (settlement.published.length > 0) hooks.published?.(settlement.published);
    if (settlement.retried.length > 0) hooks.failed?.(settlement.retried);
    return settlement;
  });
}
