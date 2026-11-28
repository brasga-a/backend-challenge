import { describe, expect, test } from 'bun:test';
import {
  type BatchSendResult,
  type BatchSettlement,
  type EventBatchSender,
  type OutboxStore,
  publishOnce,
  settleBatch,
} from '../../src/modules/messaging/application/outbox-publishing';
import { OutboxMessage } from '../../src/modules/messaging/domain/outbox-message';

const now = new Date('2026-11-28T12:00:00.000Z');
const clock = { now: () => now };

function message(id: string): OutboxMessage {
  return OutboxMessage.rehydrate({
    id,
    aggregateId: `agg-${id}`,
    eventType: 'WalletBalanceChanged',
    payload: { eventId: id },
    occurredAt: new Date('2026-11-28T11:59:00.000Z'),
    attempts: 0,
    nextAttemptAt: new Date('2026-11-28T11:59:00.000Z'),
  });
}

/** Fake da outbox: guarda o que o publisher mandou marcar. */
class FakeStore implements OutboxStore {
  published: string[] = [];
  retried: OutboxMessage[] = [];
  constructor(private readonly rows: OutboxMessage[]) {}
  async withDueBatch(limit: number, work: (m: OutboxMessage[]) => Promise<BatchSettlement>): Promise<number> {
    const batch = this.rows.slice(0, limit);
    if (batch.length === 0) return 0;
    const s = await work(batch);
    this.published.push(...s.published);
    this.retried.push(...s.retried);
    return batch.length;
  }
}

class FakeSender implements EventBatchSender {
  calls = 0;
  constructor(private readonly respond: (m: OutboxMessage[]) => BatchSendResult) {}
  async sendBatch(m: OutboxMessage[]): Promise<BatchSendResult> {
    this.calls += 1;
    return this.respond(m);
  }
}

describe('OutboxPublisher com fake SQS (ADR-005 Decision 3)', () => {
  test('sucesso parcial: só as Successful recebem published_at; as Failed são reagendadas com Code: Message', async () => {
    const store = new FakeStore([message('a'), message('b'), message('c')]);
    const sender = new FakeSender(() => ({
      type: 'RESPONSE',
      successful: ['a', 'c'],
      failed: [{ id: 'b', code: 'InternalError', message: 'boom' }],
    }));
    expect(await publishOnce(store, sender, clock)).toBe(3);
    expect(store.published).toEqual(['a', 'c']);
    expect(store.retried.map((m) => m.id)).toEqual(['b']);
    const b = store.retried[0];
    expect(b?.attempts).toBe(1);
    expect(b?.lastError).toBe('InternalError: boom');
    expect(b?.nextAttemptAt?.getTime()).toBe(now.getTime() + 1_000);
  });

  test('exceção na chamada (ambíguo): todas reagendadas, nenhuma marcada', async () => {
    const store = new FakeStore([message('a'), message('b')]);
    const sender = new FakeSender(() => ({ type: 'ERROR', error: 'TimeoutError: 5s' }));
    await publishOnce(store, sender, clock);
    expect(store.published).toEqual([]);
    expect(store.retried.map((m) => [m.id, m.attempts, m.lastError])).toEqual([
      ['a', 1, 'TimeoutError: 5s'],
      ['b', 1, 'TimeoutError: 5s'],
    ]);
  });

  test('entrada sem resposta nenhuma não é marcada como publicada', () => {
    const s = settleBatch([message('a'), message('b')], { type: 'RESPONSE', successful: ['a'], failed: [] }, now);
    expect(s.published).toEqual(['a']);
    expect(s.retried.map((m) => m.id)).toEqual(['b']);
  });

  test('lote vazio: nenhuma chamada ao SQS', async () => {
    const sender = new FakeSender(() => ({ type: 'RESPONSE', successful: [], failed: [] }));
    expect(await publishOnce(new FakeStore([]), sender, clock)).toBe(0);
    expect(sender.calls).toBe(0);
  });

  test('lote de no máximo 10 e uma única chamada por ciclo', async () => {
    const rows = Array.from({ length: 15 }, (_, i) => message(`m${i}`));
    const store = new FakeStore(rows);
    const sender = new FakeSender((m) => ({ type: 'RESPONSE', successful: m.map((x) => x.id), failed: [] }));
    expect(await publishOnce(store, sender, clock)).toBe(10);
    expect(sender.calls).toBe(1);
  });

  test('backoff da outbox cresce até 5 min', () => {
    const m = message('a');
    for (let i = 0; i < 12; i++) settleBatch([m], { type: 'ERROR', error: 'x' }, now);
    expect(m.attempts).toBe(12);
    expect(m.nextAttemptAt?.getTime()).toBe(now.getTime() + 300_000);
  });
});
