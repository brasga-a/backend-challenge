import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Message } from '@aws-sdk/client-sqs';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { isolateOutbox, outboxIds, pendingOutbox } from '../support/outbox';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, drainQueue, testSqsClient } from '../support/sqs';

// G4.6 (ADR-005 Evidence; README §11 passos 1–5): crash depois de publicar e antes de marcar.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'fault');
});
afterAll(async () => {
  await deleteRunQueues(sqs, queues);
});

const publisherOnly = { CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', HTTP_ENABLED: 'false' };

describe('FAULT_INJECT=crash_after_publish_before_mark', () => {
  test('o processo morre depois do SendMessageBatch; outra instância republica com o mesmo eventId; dedup por eventId aplica uma vez', async () => {
    const api = await startApp({ ...queues.env, CONSUMER_ENABLED: 'false', OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    const w = await createWalletHttp(api.baseUrl, '100.00');
    const bet = await submitWager(api.baseUrl, wagerBody(w));
    await api.stop();
    const aggregates = [w.walletId, bet.body['transactionId'] as string];
    const mine = new Set(await outboxIds(aggregates));
    expect(mine.size).toBe(3);
    const restore = await isolateOutbox(aggregates);
    try {
      const faulty = await startApp({ ...queues.env, ...publisherOnly, FAULT_INJECT: 'crash_after_publish_before_mark' }, { ready: 'none' });
      await faulty.proc.exited;
      expect(faulty.proc.signalCode).toBe('SIGKILL');
      const crashed = faulty.events('fault.crash_after_publish_before_mark')[0]?.['eventIds'] as string[];
      // só os eventos deste teste: linhas criadas por outro processo depois do isolateOutbox podem vir no lote (revisão A B3)
      expect(new Set(crashed.filter((id) => mine.has(id)))).toEqual(mine);
      // nada foi marcado: o commit não aconteceu
      expect((await pendingOutbox(aggregates)).length).toBe(3);

      const healthy = await startApp({ ...queues.env, ...publisherOnly }, { ready: 'stdout' });
      try {
        await pollUntil(async () => ((await pendingOutbox(aggregates)).length === 0 ? true : undefined), { what: 'outbox drenada' });
        const republished = new Set(healthy.events('outbox.published').map((e) => e['eventId'] as string));
        for (const id of mine) expect(republished.has(id)).toBe(true); // mesmo eventId, duas publicações
      } finally {
        await healthy.stop();
      }

      // consumidor de teste que deduplica por eventId (spec/04): aplica cada evento uma vez
      const received: Message[] = await drainQueue(sqs, queues.eventsUrl, 2_000);
      const applied = new Map<string, number>();
      for (const m of received) {
        const eventId = (JSON.parse(m.Body ?? '{}') as { eventId: string }).eventId;
        if (!mine.has(eventId) || applied.has(eventId)) continue;
        applied.set(eventId, 1);
      }
      expect(applied.size).toBe(3);
    } finally {
      await restore();
    }
    await assertLedgerConsistent(w.walletId);
  }, 40_000);
});
