import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { CreateQueueCommand, DeleteQueueCommand, type Message } from '@aws-sdk/client-sqs';
import { type RunningApp, startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock, newId, testDb } from '../support/db';
import { createWalletHttp } from '../support/http';
import { balanceOf, inboxRow, ledgerCount, messageData, newMessage, txCount } from '../support/messaging';
import { pollUntil } from '../support/poll';
import {
  type RunQueues,
  createScopedQueues,
  deleteRunQueues,
  drainQueue,
  queueDepth,
  sendWagerMessage,
  testSqsClient,
  wagerMessage,
} from '../support/sqs';

// G4.2 (ADR-011 § Tabela de destino e § Envio explícito à DLQ), com fila real.
const sqs = testSqsClient();
let queues: RunQueues & { env: Record<string, string> };
let app: RunningApp;
const dead: Message[] = [];

beforeAll(async () => {
  queues = await createScopedQueues(sqs, 'errors');
  app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', SQS_RETRY_MAX_DELAY_S: '1' });
}, 30_000);
afterAll(async () => {
  await app?.stop();
  await deleteRunQueues(sqs, queues);
});

/** Espera chegar à DLQ uma mensagem cujo corpo contém `marker`. */
async function deadLettered(marker: string, timeoutMs = 15_000): Promise<Message> {
  return pollUntil(
    async () => {
      dead.push(...(await drainQueue(sqs, queues.dlqUrl, 500)));
      return dead.find((m) => (m.Body ?? '').includes(marker));
    },
    { timeoutMs, intervalMs: 100, what: `mensagem ${marker} na DLQ` },
  );
}

async function inputQueueEmpty(timeoutMs = 10_000) {
  await pollUntil(
    async () => {
      const d = await queueDepth(sqs, queues.wagerUrl);
      return d.visible === 0 && d.inFlight === 0 ? true : undefined;
    },
    { timeoutMs, what: 'fila de entrada vazia' },
  );
}

const attr = (m: Message, name: string) => m.MessageAttributes?.[name]?.StringValue;

describe('permanentes → DLQ explícita com errorCode', () => {
  test('JSON inválido → DLQ VALIDATION_ERROR, dedup pelo MessageId do SQS', async () => {
    const marker = `lixo-${newId()}`;
    await sendWagerMessage(sqs, queues.wagerUrl, `{${marker}`, { groupId: 'g-json', dedupId: marker });
    const m = await deadLettered(marker);
    expect(attr(m, 'errorCode')).toBe('VALIDATION_ERROR');
    expect(m.Attributes?.['MessageDeduplicationId']).toBe(attr(m, 'originalMessageId'));
    expect(m.Attributes?.['MessageGroupId']).toBe('g-json');
    expect(attr(m, 'receiveCount')).toBe('1');
  });

  test('OPENING → KIND_NOT_ALLOWED; amount number → INVALID_MONEY; nada persiste', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const opening = newMessage(w, { kind: 'OPENING' });
    const money = newMessage(w, { money: { amount: 25.5 as unknown as string, currency: 'BRL' } });
    await sendWagerMessage(sqs, queues.wagerUrl, opening);
    await sendWagerMessage(sqs, queues.wagerUrl, money);
    const a = await deadLettered(opening['messageId'] as string);
    const b = await deadLettered(money['messageId'] as string);
    expect(attr(a, 'errorCode')).toBe('KIND_NOT_ALLOWED');
    expect(attr(b, 'errorCode')).toBe('INVALID_MONEY');
    expect(a.Attributes?.['MessageDeduplicationId']).toBe(opening['messageId'] as string);
    expect(await txCount(w.walletId)).toBe(1); // só o OPENING interno da abertura
    await assertLedgerConsistent(w.walletId);
  });

  test('mesmo messageId com payload diferente → DLQ IDEMPOTENCY_CONFLICT, saldo intacto (INV-I02)', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const messageId = `msg-${newId()}`;
    await sendWagerMessage(sqs, queues.wagerUrl, wagerMessage(messageId, messageData(w)));
    await pollUntil(async () => ((await inboxRow(messageId))?.processed_at ? true : undefined), { what: 'primeira processada' });

    const changed = wagerMessage(messageId, messageData(w, { money: { amount: '30.00', currency: 'BRL' } }));
    await sendWagerMessage(sqs, queues.wagerUrl, changed, { dedupId: `${messageId}-payload` });
    const m = await deadLettered('"30.00"');
    expect(attr(m, 'errorCode')).toBe('IDEMPOTENCY_CONFLICT');
    expect(await balanceOf(w.walletId)).toBe('75.00');
    expect(await txCount(w.walletId, 'BET')).toBe(1);
    await assertLedgerConsistent(w.walletId);
  });

  test('mesmo messageId com outra idempotencyKey (mesmo negócio) → DLQ IDEMPOTENCY_CONFLICT', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const messageId = `msg-${newId()}`;
    const data = messageData(w);
    await sendWagerMessage(sqs, queues.wagerUrl, wagerMessage(messageId, data));
    await pollUntil(async () => ((await inboxRow(messageId))?.processed_at ? true : undefined), { what: 'primeira processada' });

    const otherKey = `outra-key-${newId()}`;
    await sendWagerMessage(sqs, queues.wagerUrl, wagerMessage(messageId, { ...data, idempotencyKey: otherKey }), { dedupId: `${messageId}-key` });
    const m = await deadLettered(otherKey);
    expect(attr(m, 'errorCode')).toBe('IDEMPOTENCY_CONFLICT');
    expect(await balanceOf(w.walletId)).toBe('75.00');
    await assertLedgerConsistent(w.walletId);
  });

  test('FAILED (violação de invariante) → DLQ INTERNAL_INVARIANT_VIOLATION; a reentrega vira replay de FAILED', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const sql = testDb();
    // violação forçada por um trigger de teste que recusa (P0001) o INSERT da tx desta wallet, salvo o FAILED
    const fn = `fail_tx_${newId().replaceAll('-', '')}`;
    await sql.unsafe(`create function ${fn}() returns trigger as $$ begin
        if new.wallet_id = '${w.walletId}' and new.status <> 'FAILED' then raise exception 'falha de teste' using errcode = 'P0001'; end if;
        return new; end $$ language plpgsql`);
    await sql.unsafe(`create trigger ${fn} before insert on wager_transactions for each row execute function ${fn}()`);
    try {
      const msg = newMessage(w);
      const messageId = msg['messageId'] as string;
      await sendWagerMessage(sqs, queues.wagerUrl, msg);
      const m = await deadLettered(messageId);
      expect(attr(m, 'errorCode')).toBe('INTERNAL_INVARIANT_VIOLATION');
      const data = msg['data'] as { externalTransactionId: string };
      const [tx] = (await sql`select status::text as status, failure_code from wager_transactions where external_transaction_id = ${data.externalTransactionId}`) as {
        status: string;
        failure_code: string;
      }[];
      expect(tx).toEqual({ status: 'FAILED', failure_code: 'INTERNAL_INVARIANT_VIOLATION' });

      await sendWagerMessage(sqs, queues.wagerUrl, msg, { dedupId: `${messageId}-again` });
      await pollUntil(
        async () => (app.events('consumer.dead_lettered').filter((e) => e['messageId'] === messageId).length === 2 ? true : undefined),
        { what: 'segundo envio à DLQ' },
      );
      const second = app.events('consumer.dead_lettered').filter((e) => e['messageId'] === messageId)[1];
      expect(second?.['replay']).toBe(true);
      expect(await ledgerCount(w.walletId)).toBe(1);
    } finally {
      await sql.unsafe(`drop trigger ${fn} on wager_transactions`);
      await sql.unsafe(`drop function ${fn}()`);
    }
    await assertLedgerConsistent(w.walletId);
  }, 30_000);
});

describe('negócio terminal', () => {
  test('WALLET_NOT_FOUND → apagada, nada no banco, nada na DLQ, log warn', async () => {
    const ghost = { walletId: newId(), playerId: newId() };
    const msg = newMessage(ghost);
    await sendWagerMessage(sqs, queues.wagerUrl, msg);
    await pollUntil(
      async () => (app.events('consumer.wallet_not_found').some((e) => e['messageId'] === msg['messageId']) ? true : undefined),
      { what: 'warn de WALLET_NOT_FOUND' },
    );
    await inputQueueEmpty();
    expect(await txCount(ghost.walletId)).toBe(0);
    expect(await inboxRow(msg['messageId'] as string)).toBeUndefined();
    dead.push(...(await drainQueue(sqs, queues.dlqUrl, 1_000)));
    expect(dead.some((m) => (m.Body ?? '').includes(msg['messageId'] as string))).toBe(false);
  });
});

describe('transitórios → retry com backoff, DLQ pelo redrive', () => {
  test('wallet travada o tempo todo → 5 recebimentos com LOCK_TIMEOUT e depois a DLQ do redrive; nada persiste', async () => {
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const lock = await holdWalletLock(w.walletId);
    const msg = newMessage(w);
    const messageId = msg['messageId'] as string;
    try {
      await sendWagerMessage(sqs, queues.wagerUrl, msg);
      const m = await deadLettered(messageId, 60_000);
      expect(attr(m, 'errorCode')).toBeUndefined(); // veio pelo redrive, não pelo envio explícito
      const retries = app.events('consumer.retry_scheduled').filter((e) => e['messageId'] === messageId);
      expect(retries.length).toBe(5);
      expect(retries.every((e) => e['reason'] === 'LOCK_TIMEOUT')).toBe(true);
      expect(retries.map((e) => e['receiveCount'])).toEqual([1, 2, 3, 4, 5]);
    } finally {
      await lock.release();
    }
    expect(await txCount(w.walletId, 'BET')).toBe(0);
    expect(await inboxRow(messageId)).toBeUndefined();
    expect(await balanceOf(w.walletId)).toBe('100.00');
    await assertLedgerConsistent(w.walletId);
  }, 90_000);
});

describe('falha no envio à DLQ', () => {
  test('SendMessage na DLQ falha → a mensagem não é apagada e termina na DLQ do redrive', async () => {
    const own = await createScopedQueues(sqs, 'dlqfail');
    const brokenName = `wager-broken-dlq-${newId().slice(-12)}.fifo`;
    const broken = await sqs.send(new CreateQueueCommand({ QueueName: brokenName, Attributes: { FifoQueue: 'true' } }));
    const failing = await startApp({
      ...own.env,
      SQS_WAGER_DLQ_NAME: brokenName,
      OUTBOX_ENABLED: 'false',
      PENDING_WORKER_ENABLED: 'false',
    });
    try {
      await sqs.send(new DeleteQueueCommand({ QueueUrl: broken.QueueUrl }));
      const marker = `lixo-${newId()}`;
      await sendWagerMessage(sqs, own.wagerUrl, `{${marker}`, { groupId: 'g-broken', dedupId: marker });
      const m = await pollUntil(
        async () => (await drainQueue(sqs, own.dlqUrl, 500)).find((x) => (x.Body ?? '').includes(marker)),
        { timeoutMs: 60_000, intervalMs: 200, what: 'mensagem na DLQ do redrive' },
      );
      expect(attr(m, 'errorCode')).toBeUndefined();
      const failures = failing.events('consumer.action_failed').filter((e) => e['action'] === 'DLQ');
      expect(failures.length).toBe(5);
      expect(failing.events('consumer.dead_lettered')).toHaveLength(0);
    } finally {
      await failing.stop();
      await deleteRunQueues(sqs, own);
    }
  }, 90_000);
});
