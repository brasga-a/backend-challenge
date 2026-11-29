import { describe, expect, test } from 'bun:test';
import { parseWagerMessage } from '../../src/modules/messaging/application/wager-message';

// Mensagem do README §10.
const readme = {
  messageId: 'msg-123',
  type: 'WagerTransactionRequested',
  occurredAt: '2026-07-29T15:00:00.000Z',
  data: {
    providerId: 'provider-a',
    externalTransactionId: 'transaction-123',
    idempotencyKey: 'provider-a:transaction-123',
    playerId: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
    walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
    roundId: 'round-987',
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: { amount: '25.00', currency: 'BRL' },
  },
};

const withData = (data: Record<string, unknown>) => JSON.stringify({ ...readme, data: { ...readme.data, ...data } });

describe('mensagem de entrada (README §10; plano do G4, D4)', () => {
  test('a mensagem do README é aceita, com Money parseado e a key separada', () => {
    const parsed = parseWagerMessage(JSON.stringify(readme));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.message.messageId).toBe('msg-123');
    expect(parsed.message.idempotencyKey).toBe('provider-a:transaction-123');
    expect(parsed.message.request.money.toJSON()).toEqual({ amount: '25.00', currency: 'BRL' });
    expect('idempotencyKey' in parsed.message.request).toBe(false);
  });

  const invalid: [string, string, string][] = [
    ['corpo que não é JSON', 'isto não é json', 'VALIDATION_ERROR'],
    ['campo extra no envelope', JSON.stringify({ ...readme, extra: 1 }), 'VALIDATION_ERROR'],
    ['campo extra no data', withData({ extra: 1 }), 'VALIDATION_ERROR'],
    ['type diferente', JSON.stringify({ ...readme, type: 'Outro' }), 'VALIDATION_ERROR'],
    ['occurredAt inválido', JSON.stringify({ ...readme, occurredAt: 'ontem' }), 'VALIDATION_ERROR'],
    ['sem idempotencyKey', withData({ idempotencyKey: undefined }), 'VALIDATION_ERROR'],
    ['amount como number', withData({ money: { amount: 25.5, currency: 'BRL' } }), 'INVALID_MONEY'],
    ['amount com 3 casas', withData({ money: { amount: '25.555', currency: 'BRL' } }), 'INVALID_MONEY'],
    ['kind OPENING', withData({ kind: 'OPENING' }), 'KIND_NOT_ALLOWED'],
    ['kind desconhecido', withData({ kind: 'JACKPOT' }), 'VALIDATION_ERROR'],
    ['walletId que não é uuid', withData({ walletId: 'w-1' }), 'VALIDATION_ERROR'],
    ['messageId acima de 128', JSON.stringify({ ...readme, messageId: 'm'.repeat(129) }), 'VALIDATION_ERROR'],
    ['messageId com espaço (G8, revisão A B2)', JSON.stringify({ ...readme, messageId: 'msg 123' }), 'VALIDATION_ERROR'],
  ];
  for (const [name, body, code] of invalid) {
    test(`${name} → ${code}`, () => {
      const parsed = parseWagerMessage(body);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) return;
      expect(parsed.code).toBe(code as typeof parsed.code);
    });
  }

  test('corpo inválido ainda devolve o messageId legível (dedup do envio à DLQ)', () => {
    const parsed = parseWagerMessage(withData({ extra: 1 }));
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.messageId).toBe('msg-123');
  });

  test('corpo ilegível não tem messageId (a DLQ usa o MessageId do SQS)', () => {
    const parsed = parseWagerMessage('{');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.messageId).toBeUndefined();
  });
});
