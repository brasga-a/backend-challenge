import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock } from '../support/db';
import { createWalletHttp } from '../support/http';
import { balanceOf, newMessage, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';

// G4.3 (ADR-011 § Shutdown): SIGTERM conclui o que está em voo ou devolve a visibilidade.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'shutdown');
});
afterAll(async () => {
  await deleteRunQueues(sqs, queues);
});

const roles = { OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' };

async function inFlight(n: number) {
  await pollUntil(async () => ((await queueDepth(sqs, queues.wagerUrl)).inFlight === n ? true : undefined), {
    what: `${n} mensagem(ns) em voo`,
  });
}

describe('shutdown gracioso', () => {
  test('mensagem em voo termina dentro da carência: aplicada, apagada, processo encerrado', async () => {
    const app = await startApp({ ...queues.env, ...roles });
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const lock = await holdWalletLock(w.walletId);
    await sendWagerMessage(sqs, queues.wagerUrl, newMessage(w));
    await inFlight(1); // recebida e parada no FOR UPDATE da wallet

    const exited = app.kill('SIGTERM');
    await Bun.sleep(500);
    await lock.release();
    await exited;

    expect(app.events('consumer.acked')).toHaveLength(1);
    expect(app.events('consumer.shutdown_released')).toHaveLength(0);
    expect(app.events('worker.stopped').map((e) => e['worker'])).toContain('sqs-wager-consumer');
    expect(await txCount(w.walletId, 'BET')).toBe(1);
    const depth = await queueDepth(sqs, queues.wagerUrl);
    expect(depth.visible + depth.inFlight).toBe(0);
    await assertLedgerConsistent(w.walletId);
  }, 30_000);

  test('carência esgotada: a visibilidade volta a 0 e outra instância aplica uma vez só', async () => {
    const first = await startApp({ ...queues.env, ...roles, SHUTDOWN_GRACE_MS: '300' });
    const w = await createWalletHttp(first.baseUrl, '100.00');
    const lock = await holdWalletLock(w.walletId);
    await sendWagerMessage(sqs, queues.wagerUrl, newMessage(w));
    await inFlight(1);

    const exited = first.kill('SIGTERM');
    // devolvida antes do VisibilityTimeout (5 s nas filas de teste)
    await pollUntil(async () => ((await queueDepth(sqs, queues.wagerUrl)).visible === 1 ? true : undefined), {
      timeoutMs: 2_000,
      what: 'mensagem visível de novo',
    });
    expect(first.events('consumer.shutdown_released')[0]?.['count']).toBe(1);
    await lock.release();
    await exited;

    const second = await startApp({ ...queues.env, ...roles });
    try {
      await pollUntil(
        async () => {
          const d = await queueDepth(sqs, queues.wagerUrl);
          return d.visible === 0 && d.inFlight === 0 && (await txCount(w.walletId, 'BET')) === 1 ? true : undefined;
        },
        { timeoutMs: 15_000, what: 'mensagem aplicada pela segunda instância' },
      );
      expect(await balanceOf(w.walletId)).toBe('75.00');
      await assertLedgerConsistent(w.walletId);
    } finally {
      await second.stop();
    }
  }, 40_000);
});
