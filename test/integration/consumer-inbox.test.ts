import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { balanceOf, inboxRow, ledgerCount, messageData, newMessage, txByExternal, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, queueDepth, sendWagerMessage, testSqsClient, wagerMessage } from '../support/sqs';

// G4.1 (ADR-004 Decision 1; ADR-011): consumer com inbox na mesma transação e ack só depois do commit.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'inbox');
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

async function waitAcked(messageId: string, timeoutMs = 10_000) {
  await pollUntil(async () => ((await inboxRow(messageId))?.processed_at ? true : undefined), { timeoutMs, what: `inbox ${messageId} processada` });
  await pollUntil(
    async () => {
      const depth = await queueDepth(sqs, queues.wagerUrl);
      return depth.visible === 0 && depth.inFlight === 0 ? true : undefined;
    },
    { timeoutMs, what: 'fila de entrada vazia (ack)' },
  );
}

describe('consumer SQS com inbox', () => {
  test('mesmo messageId de dois providers (G8, revisão A M3) → as duas operações são aplicadas', async () => {
    const wa = await createWalletHttp(app.baseUrl, '100.00');
    const wb = await createWalletHttp(app.baseUrl, '100.00');
    const sharedId = `msg-${newId().slice(-6)}`; // contador próprio de cada provedor
    const fromA = newMessage(wa, {}, sharedId);
    const extB = `ext-${newId()}`;
    const fromB = newMessage(wb, { providerId: 'provider-b', externalTransactionId: extB, idempotencyKey: `provider-b:${extB}` }, sharedId);
    await sendWagerMessage(sqs, queues.wagerUrl, fromA);
    // dedupId próprio do provider-b: o FIFO deduplica por fila, não por provider (spec/04)
    await sendWagerMessage(sqs, queues.wagerUrl, fromB, { dedupId: `provider-b:${sharedId}` });
    const extA = (fromA['data'] as { externalTransactionId: string }).externalTransactionId;
    await pollUntil(async () => ((await txByExternal('provider-a', extA))?.status === 'PROCESSED' ? true : undefined), {
      timeoutMs: 15_000,
      what: 'BET do provider-a',
    });
    await pollUntil(async () => ((await txByExternal('provider-b', extB))?.status === 'PROCESSED' ? true : undefined), {
      timeoutMs: 15_000,
      what: 'BET do provider-b',
    });
    expect(await balanceOf(wa.walletId)).toBe('75.00');
    expect(await balanceOf(wb.walletId)).toBe('75.00');
    await assertLedgerConsistent(wa.walletId, wb.walletId);
  }, 30_000);

  test('BET pela fila → PROCESSED, 1 lançamento, inbox com processed_at, mensagem apagada', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const msg = newMessage(w);
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await waitAcked(msg['messageId'] as string);

    const data = msg['data'] as { externalTransactionId: string };
    expect((await txByExternal('provider-a', data.externalTransactionId))?.status).toBe('PROCESSED');
    expect(await balanceOf(w.walletId)).toBe('75.00');
    expect(await ledgerCount(w.walletId)).toBe(2); // OPENING + BET
    expect(app.events('consumer.acked').some((e) => e['messageId'] === msg['messageId'])).toBe(true);
    await assertLedgerConsistent(w.walletId);
  });

  test('mesmo messageId reentregue depois (dedup do FIFO furada) → replay pela inbox, nada novo', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const msg = newMessage(w);
    const messageId = msg['messageId'] as string;
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await waitAcked(messageId);
    const hashBefore = (await inboxRow(messageId))?.payload_hash;

    await sendWagerMessage(sqs, queues.wagerUrl, msg, { dedupId: `${messageId}-again` });
    await pollUntil(
      async () => (app.events('consumer.acked').filter((e) => e['messageId'] === messageId).length === 2 ? true : undefined),
      { what: 'segundo ack do mesmo messageId' },
    );
    const second = app.events('consumer.acked').filter((e) => e['messageId'] === messageId)[1];
    expect(second?.['replay']).toBe(true);
    expect(await balanceOf(w.walletId)).toBe('75.00');
    expect(await ledgerCount(w.walletId)).toBe(2);
    expect((await inboxRow(messageId))?.payload_hash).toBe(hashBefore);
    await assertLedgerConsistent(w.walletId);
  });

  test('mesma operação com messageId novo → replay pela transação; a inbox nova também recebe processed_at', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const data = messageData(w);
    const first = wagerMessage(`msg-${newId()}`, data);
    const second = wagerMessage(`msg-${newId()}`, data);
    await sendWagerMessage(sqs, queues.wagerUrl, first);
    await waitAcked(first['messageId'] as string);
    await sendWagerMessage(sqs, queues.wagerUrl, second);
    await waitAcked(second['messageId'] as string);

    expect(await txCount(w.walletId, 'BET')).toBe(1);
    expect(await balanceOf(w.walletId)).toBe('75.00');
    expect((await inboxRow(second['messageId'] as string))?.processed_at).not.toBeNull();
    await assertLedgerConsistent(w.walletId);
  });

  test('a mesma operação por HTTP e depois pela fila → uma única transação (mesmo use case)', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const body = wagerBody(w);
    const key = `provider-a:${body['externalTransactionId'] as string}`;
    const http = await submitWager(app.baseUrl, body, key);
    expect(http.status).toBe(201);

    const msg = wagerMessage(`msg-${newId()}`, { ...(body as unknown as ReturnType<typeof messageData>), idempotencyKey: key });
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await waitAcked(msg['messageId'] as string);

    expect(await txCount(w.walletId, 'BET')).toBe(1);
    expect(await balanceOf(w.walletId)).toBe('75.00');
    await assertLedgerConsistent(w.walletId);
  });
});
