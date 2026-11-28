import { describe, expect, test } from 'bun:test';
import { canonicalHash, canonicalJson } from '../../src/shared/canonical-json';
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

describe('canonicalJson', () => {
  test('ordena chaves recursivamente e remove espaços', () => {
    expect(canonicalJson({ b: 1, a: { d: 'x', c: [true, null] } })).toBe('{"a":{"c":[true,null],"d":"x"},"b":1}');
  });

  test('omite undefined', () => {
    expect(canonicalJson({ a: undefined, b: 'x' })).toBe('{"b":"x"}');
  });

  test.each([[1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [new Date()], [() => 1]])('rejeita %p', (v) => {
    expect(() => canonicalJson({ v })).toThrow(TypeError);
  });

  test('hash é sha256 hex de 64 caracteres', () => {
    expect(canonicalHash({ a: 'b' })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('computeWagerPayloadHash', () => {
  test('independe da ordem das chaves', () => {
    const reordered = Object.fromEntries(Object.entries(payload).reverse()) as unknown as WagerBusinessPayload;
    expect(computeWagerPayloadHash(reordered)).toBe(computeWagerPayloadHash(payload));
  });

  test('ignora campos de transporte (idempotencyKey, messageId, occurredAt)', () => {
    const withTransport = { ...payload, idempotencyKey: 'k', messageId: 'm', occurredAt: '2026-01-01' };
    expect(computeWagerPayloadHash(withTransport)).toBe(computeWagerPayloadHash(payload));
  });

  test('referência ausente e undefined geram o mesmo hash', () => {
    expect(computeWagerPayloadHash({ ...payload, referenceExternalTransactionId: undefined })).toBe(
      computeWagerPayloadHash(payload),
    );
  });

  test.each([
    ['providerId', { providerId: 'provider-b' }],
    ['externalTransactionId', { externalTransactionId: 'transaction-124' }],
    ['playerId', { playerId: 'outro-player' }],
    ['gameId', { gameId: 'outro-jogo' }],
    ['amount', { money: { amount: '25.01', currency: 'BRL' } }],
    ['currency', { money: { amount: '25.00', currency: 'USD' } }],
    ['kind', { kind: 'WIN' }],
    ['walletId', { walletId: 'other' }],
    ['roundId', { roundId: 'other' }],
    ['reference', { referenceExternalTransactionId: 'x' }],
  ])('muda quando %s muda (payload divergente ⇒ conflito)', (_f, change) => {
    expect(computeWagerPayloadHash({ ...payload, ...change })).not.toBe(computeWagerPayloadHash(payload));
  });

  test('valor fixo: SHA-256 do JSON canônico, calculado fora do código (contrato da ADR-004)', () => {
    // Oráculo independente: Python hashlib.sha256(json.dumps(p, sort_keys=True, separators=(',', ':')))
    expect(canonicalJson(payload)).toBe(
      '{"externalTransactionId":"transaction-123","gameId":"fortune-chimp","kind":"BET","money":{"amount":"25.00","currency":"BRL"},"playerId":"0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1","providerId":"provider-a","roundId":"round-987","walletId":"0192f291-27dd-7d3f-8071-5f8685deef37"}',
    );
    expect(computeWagerPayloadHash(payload)).toBe('629836932b79106b99523d06a1e7fa80689b0ea1e1c47aa3f0a5a2c87d0c4344');
  });

  test('valor estável (regressão: o algoritmo é contrato documentado)', () => {
    expect(computeWagerPayloadHash(payload)).toBe(canonicalHash(payload));
  });
});
