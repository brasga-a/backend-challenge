import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { createWalletHttp, submitWagerRetrying, wagerBody } from '../support/http';
import { balanceOf, ledgerCount, newMessage, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient } from '../support/sqs';

// C4 (design/04; INV-C03): 3 processos ao mesmo tempo na MESMA wallet, por HTTP (round-robin) e pela fila.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let apps: RunningApp[] = [];
beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'c4');
  apps = await Promise.all([0, 1, 2].map(() => startApp({ ...queues.env, OUTBOX_ENABLED: 'false' })));
}, 40_000);
afterAll(async () => {
  await Promise.all(apps.map((a) => a.stop()));
  await deleteRunQueues(sqs, queues);
});

const brl = (amount: string) => ({ amount, currency: 'BRL' });

describe('C4: 3 instâncias', () => {
  test('30 BETs por HTTP em round-robin + 30 pela fila na mesma wallet → 60 aplicadas, saldo e ledger consistentes', async () => {
    const [first] = apps;
    if (!first) throw new Error('apps não subiram');
    const w = await createWalletHttp(first.baseUrl, '1000.00');

    const http = Array.from({ length: 30 }, (_, i) => {
      const target = apps[i % apps.length] as RunningApp;
      return submitWagerRetrying(target.baseUrl, wagerBody(w, { money: brl('1.00') }));
    });
    const sqsSends = Array.from({ length: 30 }, () => sendWagerMessage(sqs, queues.wagerUrl, newMessage(w, { money: brl('1.00') })));
    const responses = await Promise.all(http);
    await Promise.all(sqsSends);
    expect(responses.every((r) => r.status === 201)).toBe(true);

    await pollUntil(
      async () => {
        const d = await queueDepth(sqs, queues.wagerUrl);
        return d.visible === 0 && d.inFlight === 0 && (await txCount(w.walletId, 'BET')) === 60 ? true : undefined;
      },
      { timeoutMs: 40_000, what: '60 BETs aplicadas' },
    );
    const consumedBy = apps.map((a) => a.events('consumer.acked').length);
    console.log(`C4: mensagens consumidas por instância: ${consumedBy.join(', ')}`);
    expect(await balanceOf(w.walletId)).toBe('940.00');
    expect(await ledgerCount(w.walletId)).toBe(61);
    await assertLedgerConsistent(w.walletId);
  }, 60_000);
});
