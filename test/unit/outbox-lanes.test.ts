// ADR-012 passo 3: o OutboxPublisher roda N laços concorrentes por instância. Fake da outbox com claim que tira as
// linhas da fila (como o SKIP LOCKED): cada evento sai uma vez só, e até N lotes ficam em voo ao mesmo tempo.
import { expect, test } from 'bun:test';
import type { SQSClient } from '@aws-sdk/client-sqs';
import type { BatchSettlement, OutboxStore } from '../../src/modules/messaging/application/outbox-publishing';
import { OutboxMessage } from '../../src/modules/messaging/domain/outbox-message';
import { OutboxPublisher } from '../../src/modules/messaging/infrastructure/outbox.publisher';

const at = new Date('2026-11-28T11:59:00.000Z');
const message = (i: number) =>
  OutboxMessage.rehydrate({ id: `e${i}`, aggregateId: `agg-${i}`, eventType: 'WalletBalanceChanged', payload: { i }, occurredAt: at, attempts: 0, nextAttemptAt: at });

class SkipLockedStore implements OutboxStore {
  inFlight = 0;
  maxInFlight = 0;
  published: string[] = [];
  constructor(private readonly pending: OutboxMessage[]) {}
  async withDueBatch(limit: number, work: (m: OutboxMessage[]) => Promise<BatchSettlement>): Promise<number> {
    const batch = this.pending.splice(0, limit);
    if (batch.length === 0) return 0;
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      await Bun.sleep(15);
      const s = await work(batch);
      this.published.push(...s.published);
      return batch.length;
    } finally {
      this.inFlight--;
    }
  }
}

/** SQS falso: confirma todas as entradas do `SendMessageBatch`. */
const sqs = {
  send: async (cmd: { input: { Entries?: { Id?: string }[] } }) => ({ Successful: (cmd.input.Entries ?? []).map((e) => ({ Id: e.Id })), Failed: [] }),
} as unknown as SQSClient;

async function run(lanes: number) {
  const store = new SkipLockedStore(Array.from({ length: 300 }, (_, i) => message(i)));
  const publisher = new OutboxPublisher(store, sqs, { now: () => at }, { crashAfterPublishBeforeMark: false, resolveQueueUrl: async () => 'q', lanes });
  await publisher.start();
  const deadline = Date.now() + 5_000;
  while (store.published.length < 300 && Date.now() < deadline) await Bun.sleep(10);
  await publisher.stop();
  return store;
}

test('3 laços: cada evento publicado uma vez, até 3 lotes em voo', async () => {
  const store = await run(3);
  expect(store.published.length).toBe(300);
  expect(new Set(store.published).size).toBe(300);
  expect(store.maxInFlight).toBe(3);
});

test('1 laço (padrão anterior): um lote por vez', async () => {
  const store = await run(1);
  expect(new Set(store.published).size).toBe(300);
  expect(store.maxInFlight).toBe(1);
});
