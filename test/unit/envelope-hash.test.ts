import { describe, expect, test } from 'bun:test';
import { computeEnvelopeHash } from '../../src/modules/messaging/application/envelope-hash';
import { computeWagerPayloadHash, type WagerBusinessPayload } from '../../src/modules/wagering/domain/wager-payload';

const payload: WagerBusinessPayload = {
  providerId: 'provider-a',
  externalTransactionId: 'transaction-123',
  playerId: '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1',
  walletId: '0192f291-27dd-7d3f-8071-5f8685deef37',
  roundId: 'round-987',
  gameId: 'fortune-chimp',
  kind: 'BET',
  money: { amount: '25.00', currency: 'BRL' },
};

describe('hash de envelope da inbox (ADR-004 Decision 1)', () => {
  test('estável à ordem das chaves', () => {
    const reordered = Object.fromEntries(Object.entries(payload).reverse()) as unknown as WagerBusinessPayload;
    expect(computeEnvelopeHash('k-1', reordered)).toBe(computeEnvelopeHash('k-1', payload));
  });

  test('muda quando só a idempotencyKey muda', () => {
    expect(computeEnvelopeHash('k-1', payload)).not.toBe(computeEnvelopeHash('k-2', payload));
  });

  test('muda quando um campo de negócio muda', () => {
    expect(computeEnvelopeHash('k-1', { ...payload, money: { amount: '25.01', currency: 'BRL' } })).not.toBe(
      computeEnvelopeHash('k-1', payload),
    );
  });

  test('difere do payloadHash de negócio da transação', () => {
    expect(computeEnvelopeHash('k-1', payload)).not.toBe(computeWagerPayloadHash(payload));
  });

  test('referência ausente e undefined dão o mesmo hash (campo omitido)', () => {
    expect(computeEnvelopeHash('k-1', { ...payload, referenceExternalTransactionId: undefined })).toBe(
      computeEnvelopeHash('k-1', payload),
    );
  });

  test('64 caracteres hex minúsculos', () => {
    expect(computeEnvelopeHash('k-1', payload)).toMatch(/^[0-9a-f]{64}$/);
  });
});
