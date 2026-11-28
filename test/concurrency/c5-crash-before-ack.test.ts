import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { testDb } from '../support/db';
import { createWalletHttp } from '../support/http';
import { metricValue, readMetrics } from '../support/metrics';
import { balanceOf, inboxRow, ledgerCount, newMessage, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';

// C5 (design/04; INV-I05, INV-M04): o worker morre depois do commit e antes do ack.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'c5');
});
afterAll(async () => {
  await deleteRunQueues(sqs, queues);
});

describe('C5: crash depois do commit e antes do ack', () => {
  test('a mensagem reaparece, outra instância consome, a inbox detecta a duplicata: 1 lançamento', async () => {
    const roles = { OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' };
    const crashing = await startApp({ ...queues.env, ...roles, FAULT_INJECT: 'crash_after_commit_before_ack' });
    const w = await createWalletHttp(crashing.baseUrl, '100.00');
    const msg = newMessage(w);
    const messageId = msg['messageId'] as string;
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await crashing.proc.exited;
    expect(crashing.proc.signalCode).toBe('SIGKILL');
    expect(crashing.events('fault.crash_after_commit_before_ack')[0]?.['messageId']).toBe(messageId);

    // o commit aconteceu: a aposta e a inbox estão no banco, mas a mensagem não foi apagada
    expect(await txCount(w.walletId, 'BET')).toBe(1);
    expect((await inboxRow(messageId))?.processed_at).not.toBeNull();
    expect((await queueDepth(sqs, queues.wagerUrl)).inFlight).toBe(1);

    const survivor = await startApp({ ...queues.env, ...roles });
    try {
      await pollUntil(
        async () => (survivor.events('consumer.acked').some((e) => e['messageId'] === messageId) ? true : undefined),
        { timeoutMs: 20_000, what: 'mensagem reentregue após a visibilidade' },
      );
      const ack = survivor.events('consumer.acked').find((e) => e['messageId'] === messageId);
      expect(ack?.['replay']).toBe(true);
      // design/04: a inbox detecta a duplicata e a instância sobrevivente conta em inbox_duplicates_total (G6)
      expect(survivor.events('inbox.duplicate').some((e) => e['messageId'] === messageId)).toBe(true);
      const metrics = await readMetrics(survivor.baseUrl);
      expect(metricValue(metrics, 'inbox_duplicates_total')).toBe(1);
      expect(metricValue(metrics, 'idempotent_replays_total', { source: 'sqs' })).toBe(1);
      expect(await txCount(w.walletId, 'BET')).toBe(1);
      expect(await ledgerCount(w.walletId)).toBe(2);
      expect(await balanceOf(w.walletId)).toBe('75.00');
      const [inbox] = (await testDb()`select count(*)::int as n from inbox_messages where message_id = ${messageId}`) as { n: number }[];
      expect(inbox?.n).toBe(1);
      const d = await queueDepth(sqs, queues.wagerUrl);
      expect(d.visible + d.inFlight).toBe(0);
    } finally {
      await survivor.stop();
    }
    await assertLedgerConsistent(w.walletId);
  }, 60_000);
});
