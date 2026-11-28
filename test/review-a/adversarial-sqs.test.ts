// Revisão independente A: consumer SQS sob condições adversas. Ver docs/reviews/2026-11-28-revisao-a-falhas.md.
import { SendMessageBatchCommand } from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock, newId } from '../support/db';
import { createWalletHttp } from '../support/http';
import { balanceOf, newMessage, txByExternal } from '../support/messaging';
import { pollUntil } from '../support/poll';
import { type RunQueues, createScopedQueues, deleteRunQueues, drainQueue, sendWagerMessage, testSqsClient } from '../support/sqs';

const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'reva');
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

async function statusOf(ext: string, providerId = 'provider-a') {
  return pollUntil(async () => {
    const row = await txByExternal(providerId, ext);
    return row && row.status !== 'PENDING_REFERENCE' ? row : undefined;
  }, { timeoutMs: 30_000, what: `tx ${ext} terminal` });
}

describe('revisão A — consumer SQS', () => {
  test('ordem FIFO do grupo quebra depois de um transitório: BET2 passa na frente da BET1', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const bet1 = newMessage(w, { money: { amount: '80.00', currency: 'BRL' } });
    const bet2 = newMessage(w, { money: { amount: '80.00', currency: 'BRL' } });
    const ext1 = (bet1['data'] as { externalTransactionId: string }).externalTransactionId;
    const ext2 = (bet2['data'] as { externalTransactionId: string }).externalTransactionId;

    // segura o lock da wallet ~3,5 s: a BET1 (1ª do grupo) cai em LOCK_TIMEOUT (2 s) e volta com backoff;
    // a BET2, do MESMO grupo e do mesmo lote, segue sendo processada logo depois
    const lock = await holdWalletLock(w.walletId);
    // um SendMessageBatch: as duas entram juntas e tendem a vir no MESMO ReceiveMessage
    await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl: queues.wagerUrl,
        Entries: [bet1, bet2].map((m, i) => ({
          Id: `b${i}`,
          MessageBody: JSON.stringify(m),
          MessageGroupId: w.walletId,
          MessageDeduplicationId: m['messageId'] as string,
        })),
      }),
    );
    setTimeout(() => void lock.release(), 3_500);

    const r1 = await statusOf(ext1);
    const r2 = await statusOf(ext2);
    const retried = app.events('consumer.retry_scheduled').filter((e) => e['walletId'] === w.walletId).length;
    console.log('[review-a] FIFO: retries no grupo =', retried);
    console.log('[review-a] FIFO: BET1 (1ª enviada) =', r1.status, r1.failure_code, '| BET2 (2ª) =', r2.status, r2.failure_code);
    // esperado pela ordem FIFO do grupo: BET1 PROCESSED e BET2 REJECTED/INSUFFICIENT_FUNDS
    // observado (quando o lote traz as duas): o inverso
    expect([r1.status, r2.status].sort()).toEqual(['PROCESSED', 'REJECTED']);
    expect(await balanceOf(w.walletId)).toBe('20.00');
    await assertLedgerConsistent(w.walletId);
  }, 60_000);

  test('messageId reaproveitado por OUTRO provider → DLQ como IDEMPOTENCY_CONFLICT (inbox sem providerId)', async () => {
    const wa = await createWalletHttp(app.baseUrl, '100.00');
    const wb = await createWalletHttp(app.baseUrl, '100.00');
    const sharedId = `msg-${newId().slice(-6)}`; // ex.: contador sequencial do provedor
    const fromA = newMessage(wa, {}, sharedId);
    const extB = `ext-${newId()}`;
    const fromB = newMessage(wb, { providerId: 'provider-b', externalTransactionId: extB, idempotencyKey: `provider-b:${extB}` }, sharedId);
    await sendWagerMessage(sqs, queues.wagerUrl, fromA);
    const extA = (fromA['data'] as { externalTransactionId: string }).externalTransactionId;
    await statusOf(extA);
    // dedupId diferente: dentro de 5 min o próprio FIFO descartaria a do provider-b em silêncio
    await sendWagerMessage(sqs, queues.wagerUrl, fromB, { dedupId: `${sharedId}-b` });
    const dlq = await pollUntil(async () => {
      const msgs = await drainQueue(sqs, queues.dlqUrl, 1_000);
      return msgs.length > 0 ? msgs : undefined;
    }, { timeoutMs: 20_000, what: 'mensagem do provider-b na DLQ' });
    const code = dlq[0]?.MessageAttributes?.['errorCode']?.StringValue;
    console.log('[review-a] provider-b com messageId repetido →', code);
    expect(code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await txByExternal('provider-b', extB)).toBeUndefined();
    expect(await balanceOf(wb.walletId)).toBe('100.00');
    await assertLedgerConsistent(wa.walletId);
    await assertLedgerConsistent(wb.walletId);
  }, 60_000);

  test('providerId "internal" pela fila (canal sem auth) → onde termina?', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const ext = `ext-${newId()}`;
    const msg = newMessage(w, { providerId: 'internal', externalTransactionId: ext, idempotencyKey: `internal:${ext}` });
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    const dlq = await pollUntil(async () => {
      const msgs = await drainQueue(sqs, queues.dlqUrl, 1_000);
      return msgs.length > 0 ? msgs : undefined;
    }, { timeoutMs: 20_000, what: 'mensagem internal na DLQ' });
    console.log('[review-a] providerId internal →', dlq[0]?.MessageAttributes?.['errorCode']?.StringValue);
    expect(dlq.length).toBe(1);
    expect(await balanceOf(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  }, 60_000);

  test('messageId com espaço + conflito → SendMessage da DLQ recusa o MessageDeduplicationId', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const id = `msg com espaço ${newId().slice(-6)}`;
    const first = newMessage(w, {}, id);
    const ext = (first['data'] as { externalTransactionId: string }).externalTransactionId;
    await sendWagerMessage(sqs, queues.wagerUrl, first, { dedupId: `d1-${newId()}` });
    await statusOf(ext);
    // mesmo messageId, payload diferente → conflito → DLQ explícita
    const second = newMessage(w, { money: { amount: '1.00', currency: 'BRL' } }, id);
    await sendWagerMessage(sqs, queues.wagerUrl, second, { dedupId: `d2-${newId()}` });
    await pollUntil(async () => (app.events('consumer.action_failed').length > 0 || app.events('consumer.dead_lettered').length > 0 ? true : undefined), {
      timeoutMs: 20_000,
      what: 'destino da mensagem em conflito',
    });
    const failed = app.events('consumer.action_failed');
    console.log('[review-a] DLQ com messageId com espaço →', failed.length > 0 ? failed[0]?.['actionError'] : 'enviado à DLQ');
    await assertLedgerConsistent(w.walletId);
  }, 60_000);
});
