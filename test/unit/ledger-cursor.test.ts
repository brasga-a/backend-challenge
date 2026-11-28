import { describe, expect, test } from 'bun:test';
import { RequestValidationError } from '../../src/application/errors';
import {
  decodeLedgerCursor,
  encodeLedgerCursor,
  LEDGER_DEFAULT_LIMIT,
  parseLedgerLimit,
} from '../../src/modules/wallet/application/ledger-cursor';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

describe('cursor do ledger (design/01 § Consultas)', () => {
  test('codifica base64url({"v": n}) e decodifica de volta', () => {
    const cursor = encodeLedgerCursor(42);
    expect(cursor).toBe(b64('{"v":42}'));
    expect(cursor).not.toMatch(/[=+/]/);
    expect(decodeLedgerCursor(cursor)).toBe(42);
    expect(decodeLedgerCursor(encodeLedgerCursor(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
  });

  test('não codifica versão inválida', () => {
    for (const v of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => encodeLedgerCursor(v)).toThrow(RangeError);
    }
  });

  test.each([
    ['vazio', ''],
    ['caractere fora do base64url', 'eyJ2Ijo0Mn0='],
    ['não é JSON', b64('v=42')],
    ['JSON array', b64('[42]')],
    ['null', b64('null')],
    ['chave extra', b64('{"v":42,"x":1}')],
    ['chave errada', b64('{"w":42}')],
    ['v string', b64('{"v":"42"}')],
    ['v zero', b64('{"v":0}')],
    ['v negativo', b64('{"v":-3}')],
    ['v fracionário', b64('{"v":4.5}')],
    ['v fora do inteiro seguro', b64('{"v":9007199254740993}')],
    ['forma não canônica', b64('{ "v": 42 }')],
    ['longo demais', 'A'.repeat(65)],
  ])('rejeita cursor inválido: %s', (_name, cursor) => {
    expect(() => decodeLedgerCursor(cursor)).toThrow(RequestValidationError);
  });
});

describe('limit do ledger', () => {
  test('ausente → padrão 50; aceita 1 e 200', () => {
    expect(parseLedgerLimit(undefined)).toBe(LEDGER_DEFAULT_LIMIT);
    expect(parseLedgerLimit('1')).toBe(1);
    expect(parseLedgerLimit('200')).toBe(200);
  });

  test.each(['0', '201', '-1', '1.5', 'abc', '', ' 5', '05', '1e2'])('rejeita limit %p', (raw) => {
    expect(() => parseLedgerLimit(raw)).toThrow(RequestValidationError);
  });
});
