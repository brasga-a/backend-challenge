import { describe, expect, test } from 'bun:test';
import { InvalidMessageStateError } from '../../src/shared/errors';
import { InboxMessage } from '../../src/modules/messaging/domain/inbox-message';
import { OutboxMessage } from '../../src/modules/messaging/domain/outbox-message';
import { WalletBalanceChanged } from '../../src/modules/messaging/domain/events/wagering-events';
import { WagerTransactionKind as K } from '../../src/modules/wagering/domain/wager-transaction';
import { FailureCode as F } from '../../src/modules/wagering/domain/failure-code';
import { makeTx, openWallet, settle, T0 } from '../support/domain-fixtures';

function balanceChangedEvent(): WalletBalanceChanged {
  const w = openWallet('100.00');
  const o = settle(makeTx({ kind: K.Bet, amount: '25.00' }), w);
  const ev = o.events.find((e) => e.eventType === 'WalletBalanceChanged');
  if (!(ev instanceof WalletBalanceChanged)) throw new Error('missing event');
  return ev;
}

describe('IntegrationEvent', () => {
  test('envelope com eventType/version no tipo e Money como MoneyProps', () => {
    const json = balanceChangedEvent().toJSON();
    expect(json.eventType).toBe('WalletBalanceChanged');
    expect(json.version).toBe(1);
    expect(json.occurredAt).toBe(T0.toISOString());
    expect(json.correlationId).toBe('corr-1');
    expect(json.data.money).toEqual({ amount: '25.00', currency: 'BRL' });
    expect(json.data.balanceBefore).toEqual({ amount: '100.00', currency: 'BRL' });
    expect(json.data.balanceAfter).toEqual({ amount: '75.00', currency: 'BRL' });
    expect(json.data.walletVersion).toBe(2);
  });

  test('payload é JSON estável (round-trip idêntico)', () => {
    const json = balanceChangedEvent().toJSON();
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });

  test('data é imutável', () => {
    const ev = balanceChangedEvent();
    expect(Object.isFrozen(ev.data)).toBe(true);
    expect(Object.isFrozen(ev.data.money)).toBe(true);
  });

  test('cada evento recebe eventId próprio', () => {
    const o = settle(makeTx({ kind: K.Bet, amount: '1.00' }), openWallet('10.00'));
    const ids = o.events.map((e) => e.eventId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('Eventos de transação', () => {
  test('WagerTransactionRejected carrega o failureCode da transação', () => {
    const tx = makeTx({ kind: K.Bet, amount: '10.01' });
    const o = settle(tx, openWallet('10.00'));
    const data = o.events[0]?.toJSON().data as { failureCode: string };
    expect(o.events[0]?.eventType).toBe('WagerTransactionRejected');
    expect(data.failureCode).toBe(F.InsufficientFunds);
  });

  test('WagerTransactionPendingReference carrega o nextAttemptAt da transação', () => {
    const tx = makeTx({ kind: K.Refund, ref: 'bet-futura' });
    const o = settle(tx, openWallet('10.00'));
    const data = o.events[0]?.toJSON().data as { nextAttemptAt: string };
    expect(o.events[0]?.eventType).toBe('WagerTransactionPendingReference');
    expect(data.nextAttemptAt).toBe(new Date(T0.getTime() + 10).toISOString()); // FAST_RETRY: base 10 ms
    expect(tx.nextAttemptAt?.toISOString()).toBe(data.nextAttemptAt);
  });
});

describe('OutboxMessage', () => {
  test('enqueue usa eventId como id e já nasce devido', () => {
    const ev = balanceChangedEvent();
    const m = OutboxMessage.enqueue(ev);
    expect(m.id).toBe(ev.eventId);
    expect(m.eventType).toBe('WalletBalanceChanged');
    expect(m.isPending()).toBe(true);
    expect(m.isDue(T0)).toBe(true);
    expect((m.payload as { eventId: string }).eventId).toBe(ev.eventId);
  });

  test('scheduleRetry com backoff exponencial', () => {
    const m = OutboxMessage.enqueue(balanceChangedEvent());
    const cfg = { baseDelayMs: 100, maxDelayMs: 350 };
    m.scheduleRetry(T0, 'boom', cfg);
    expect(m.attempts).toBe(1);
    expect(m.nextAttemptAt?.getTime()).toBe(T0.getTime() + 100);
    expect(m.isDue(T0)).toBe(false);
    m.scheduleRetry(T0, 'boom', cfg);
    expect(m.nextAttemptAt?.getTime()).toBe(T0.getTime() + 200);
    m.scheduleRetry(T0, 'boom', cfg);
    expect(m.nextAttemptAt?.getTime()).toBe(T0.getTime() + 350); // limitado
    expect(m.lastError).toBe('boom');
  });

  test('markPublished uma vez', () => {
    const m = OutboxMessage.enqueue(balanceChangedEvent());
    m.markPublished(T0);
    expect(m.isPending()).toBe(false);
    expect(m.isDue(T0)).toBe(false);
    expect(() => m.markPublished(T0)).toThrow(InvalidMessageStateError);
    expect(() => m.scheduleRetry(T0)).toThrow(InvalidMessageStateError);
  });
});

describe('OutboxMessage — reidratação e erro', () => {
  const state = {
    id: 'evt-1',
    aggregateId: 'tx-1',
    eventType: 'WalletBalanceChanged',
    payload: {},
    occurredAt: T0,
    attempts: 2,
  };

  test('rehydrate preserva publicado: não volta a ser pendente (INV-M02)', () => {
    const m = OutboxMessage.rehydrate({ ...state, publishedAt: T0 });
    expect(m.isPending()).toBe(false);
    expect(m.publishedAt?.getTime()).toBe(T0.getTime());
    expect(() => m.markPublished(T0)).toThrow(InvalidMessageStateError);
  });

  test('lastError é truncado em 1000 caracteres', () => {
    const m = OutboxMessage.rehydrate(state);
    m.scheduleRetry(T0, 'x'.repeat(2_000));
    expect(m.lastError).toHaveLength(1_000);
  });
});

describe('InboxMessage', () => {
  test('receive → markProcessed uma vez', () => {
    const m = InboxMessage.receive({ messageId: 'msg-1', consumerName: 'c', payloadHash: 'h', receivedAt: T0 });
    expect(m.isProcessed()).toBe(false);
    m.markProcessed(T0);
    expect(m.isProcessed()).toBe(true);
    expect(() => m.markProcessed(T0)).toThrow(InvalidMessageStateError);
  });

  test('exige messageId', () => {
    expect(() => InboxMessage.receive({ messageId: '', consumerName: 'c', payloadHash: 'h', receivedAt: T0 })).toThrow(
      InvalidMessageStateError,
    );
  });
});

describe('InboxMessage — validação e reidratação', () => {
  test('exige consumerName', () => {
    expect(() => InboxMessage.receive({ messageId: 'm', consumerName: '', payloadHash: 'h', receivedAt: T0 })).toThrow(
      InvalidMessageStateError,
    );
  });

  test('rehydrate preserva processado: não processa de novo (INV-I05)', () => {
    const m = InboxMessage.rehydrate({ messageId: 'm', consumerName: 'c', payloadHash: 'h', receivedAt: T0, processedAt: T0 });
    expect(m.isProcessed()).toBe(true);
    expect(() => m.markProcessed(T0)).toThrow(InvalidMessageStateError);
  });
});
