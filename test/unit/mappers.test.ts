import { describe, expect, test } from 'bun:test';
import { Money } from '../../src/shared/money';
import { FailureCode } from '../../src/modules/wagering/domain/failure-code';
import { WagerTransactionKind as K } from '../../src/modules/wagering/domain/wager-transaction';
import { WagerTransactionMapper } from '../../src/modules/wagering/infrastructure/wager-transaction.mapper';
import { LedgerEntryMapper, WalletMapper } from '../../src/modules/wallet/infrastructure/wallet.mapper';
import { InboxMessageMapper, OutboxMessageMapper } from '../../src/modules/messaging/infrastructure/messaging.mapper';
import { InboxMessage } from '../../src/modules/messaging/domain/inbox-message';
import { OutboxMessage } from '../../src/modules/messaging/domain/outbox-message';
import { brl, makeTx, openWallet, settle, T0 } from '../support/domain-fixtures';

// Mappers linha ↔ domínio (ADR-002 R4/R6), sem banco: dinheiro sempre string + moeda, nunca number.
describe('WalletMapper', () => {
  test('ida e volta preserva saldo, versão e datas', () => {
    const w = openWallet('9999999999999999.99');
    const row = WalletMapper.toRow(w);
    expect(row.balanceAmount).toBe('9999999999999999.99');
    expect(typeof row.balanceAmount).toBe('string');
    const back = WalletMapper.toDomain(row);
    expect(back.balance.equals(w.balance)).toBe(true);
    expect(back.version).toBe(w.version);
    expect(back.updatedAt.getTime()).toBe(w.updatedAt.getTime());
  });

  test('char(3) com espaços à direita vira o código exato', () => {
    const row = { ...WalletMapper.toRow(openWallet('1.00')), currency: 'BRL ' };
    expect(WalletMapper.toDomain(row).currency).toBe('BRL');
  });
});

describe('LedgerEntryMapper', () => {
  test('ida e volta de um DEBIT', () => {
    const w = openWallet('100.00');
    const r = w.debit(brl('25.00'), { transactionId: 't', ledgerEntryId: 'e', at: T0 });
    if (!r.ok) throw new Error('debit');
    const row = LedgerEntryMapper.toRow(r.entry);
    expect(row).toMatchObject({ direction: 'DEBIT', amount: '25.00', balanceBefore: '100.00', balanceAfter: '75.00', walletVersion: 2 });
    const back = LedgerEntryMapper.toDomain(row);
    expect(back.isBalanced()).toBe(true);
    expect(back.money.equals(r.entry.money)).toBe(true);
  });
});

describe('WagerTransactionMapper', () => {
  test('REJECTED guarda saldo observado na moeda da wallet (result_balance_currency, INV-I03)', () => {
    const tx = makeTx({ currency: 'USD' });
    settle(tx, openWallet('100.00'));
    const row = WagerTransactionMapper.toRow(tx);
    expect(row).toMatchObject({
      status: 'REJECTED',
      failureCode: FailureCode.CurrencyMismatch,
      currency: 'USD',
      resultBalanceAmount: '100.00',
      resultBalanceCurrency: 'BRL',
    });
    const back = WagerTransactionMapper.toDomain(row);
    expect(back.resultBalance?.equals(brl('100.00'))).toBe(true);
    expect(back.money.equals(Money.from({ amount: '25.00', currency: 'USD' }))).toBe(true);
  });

  test('PENDING_REFERENCE guarda nextAttemptAt e sem saldo', () => {
    const tx = makeTx({ kind: K.Refund, ref: 'bet-x' });
    settle(tx, openWallet('1.00'));
    const row = WagerTransactionMapper.toRow(tx);
    expect(row.status).toBe('PENDING_REFERENCE');
    expect(row.resultBalanceAmount).toBeNull();
    expect(row.resultBalanceCurrency).toBeNull();
    const back = WagerTransactionMapper.toDomain(row);
    expect(back.nextAttemptAt?.getTime()).toBe(tx.nextAttemptAt?.getTime());
    expect(back.referenceExternalTransactionId).toBe('bet-x');
  });

  test('PENDING não pode ser persistida', () => {
    expect(() => WagerTransactionMapper.toRow(makeTx())).toThrow(/PENDING/);
  });

  test('valores desconhecidos no banco são erro, não cast silencioso', () => {
    const tx = makeTx();
    settle(tx, openWallet('100.00'));
    const row = WagerTransactionMapper.toRow(tx);
    expect(() => WagerTransactionMapper.toDomain({ ...row, status: 'PENDING_X' })).toThrow(/status/);
    expect(() => WagerTransactionMapper.toDomain({ ...row, failureCode: 'NOPE' })).toThrow(/failure_code/);
  });
});

describe('Outbox e Inbox', () => {
  test('outbox: ida e volta preserva payload e estado pendente', () => {
    const o = settle(makeTx(), openWallet('100.00'));
    const event = o.events[0];
    if (!event) throw new Error('sem evento');
    const msg = OutboxMessage.enqueue(event);
    const back = OutboxMessageMapper.toDomain(OutboxMessageMapper.toRow(msg));
    expect(back.id).toBe(event.eventId);
    expect(back.isPending()).toBe(true);
    expect(back.payload).toEqual(msg.payload);
  });

  test('inbox: ida e volta preserva processado', () => {
    const m = InboxMessage.receive({ messageId: 'm', consumerName: 'c', payloadHash: 'h', receivedAt: T0 });
    m.markProcessed(T0);
    expect(InboxMessageMapper.toDomain(InboxMessageMapper.toRow(m)).isProcessed()).toBe(true);
  });
});
