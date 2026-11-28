import { describe, expect, test } from 'bun:test';
import { CurrencyMismatchError, InvalidMoneyError } from '../../src/shared/errors';
import { Money } from '../../src/shared/money';

const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });

describe('Money.from — contrato de entrada', () => {
  test.each(['0.00', '0.01', '25.00', '1000.00', '9999999999999999.99'])('aceita %p', (amount) => {
    expect(brl(amount).toString()).toBe(amount);
  });

  test.each([
    ['vazio', ''],
    ['sem casas decimais', '25'],
    ['uma casa decimal', '25.5'],
    ['três casas decimais (sem arredondar)', '25.555'],
    ['negativo', '-1.00'],
    ['notação científica', '1e3'],
    ['notação científica decimal', '1.00e2'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['zero à esquerda', '01.00'],
    ['espaço', ' 1.00'],
    ['vírgula', '1,00'],
    ['sinal +', '+1.00'],
    ['hexadecimal', '0x10'],
    ['mais de 16 dígitos inteiros', '12345678901234567.00'],
  ])('rejeita %s (%p)', (_label, amount) => {
    expect(() => brl(amount)).toThrow(InvalidMoneyError);
  });

  test('rejeita amount que não é string (number proibido)', () => {
    expect(() => Money.from({ amount: 25 as unknown as string, currency: 'BRL' })).toThrow(InvalidMoneyError);
  });

  test.each(['brl', 'BR', 'BRLL', '', '123'])('rejeita moeda %p', (currency) => {
    expect(() => Money.from({ amount: '1.00', currency })).toThrow(InvalidMoneyError);
  });

  test('rejeita objeto nulo', () => {
    expect(() => Money.from(null as unknown as { amount: string; currency: string })).toThrow(InvalidMoneyError);
  });
});

describe('Money — aritmética exata', () => {
  test('0.10 + 0.20 == 0.30 (sem erro de ponto flutuante)', () => {
    expect(brl('0.10').add(brl('0.20')).equals(brl('0.30'))).toBe(true);
  });

  test('subtração pode ficar negativa (quem proíbe é a Wallet)', () => {
    const r = brl('20.00').subtract(brl('80.00'));
    expect(r.isNegative()).toBe(true);
    expect(r.toString()).toBe('-60.00');
  });

  test('negate', () => {
    expect(brl('1.50').negate().toString()).toBe('-1.50');
    expect(brl('0.00').negate().isZero()).toBe(true);
  });

  test('valores grandes sem perda', () => {
    const big = brl('9999999999999999.99');
    expect(big.add(brl('0.01')).toString()).toBe('10000000000000000.00');
  });

  test('comparações', () => {
    expect(brl('1.00').isLessThan(brl('1.01'))).toBe(true);
    expect(brl('1.01').isLessThan(brl('1.00'))).toBe(false);
    expect(brl('0.00').isZero()).toBe(true);
    expect(brl('0.01').isPositive()).toBe(true);
    expect(brl('1.00').equals(Money.from({ amount: '1.00', currency: 'USD' }))).toBe(false);
  });

  test('zero', () => {
    expect(Money.zero('BRL').toString()).toBe('0.00');
    expect(() => Money.zero('brl')).toThrow(InvalidMoneyError);
  });
});

describe('Money — moedas e imutabilidade', () => {
  const usd = Money.from({ amount: '1.00', currency: 'USD' });

  test.each([
    ['add', (a: Money, b: Money) => a.add(b)],
    ['subtract', (a: Money, b: Money) => a.subtract(b)],
    ['isLessThan', (a: Money, b: Money) => a.isLessThan(b)],
  ] as const)('%s entre moedas diferentes lança CurrencyMismatchError', (_name, op) => {
    expect(() => op(brl('1.00'), usd)).toThrow(CurrencyMismatchError);
  });

  test('operações retornam nova instância e não alteram a original', () => {
    const a = brl('10.00');
    const b = a.add(brl('5.00'));
    expect(a.toString()).toBe('10.00');
    expect(b).not.toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
  });

  test('serialização', () => {
    expect(brl('25.00').toJSON()).toEqual({ amount: '25.00', currency: 'BRL' });
    expect(JSON.stringify({ m: brl('0.05') })).toBe('{"m":{"amount":"0.05","currency":"BRL"}}');
  });

  test('fromStored aceita valores persistidos e negativos', () => {
    expect(Money.fromStored('123456789012345678.00', 'BRL').toString()).toBe('123456789012345678.00');
    expect(Money.fromStored('-5.00', 'BRL').isNegative()).toBe(true);
    expect(() => Money.fromStored('5.0', 'BRL')).toThrow(InvalidMoneyError);
  });

  test('fromStored: limite de numeric(20,2) é 18 dígitos inteiros', () => {
    expect(Money.fromStored('999999999999999999.99', 'BRL').toString()).toBe('999999999999999999.99');
    expect(Money.fromStored('-999999999999999999.99', 'BRL').isNegative()).toBe(true);
    expect(() => Money.fromStored('1000000000000000000.00', 'BRL')).toThrow(InvalidMoneyError);
  });
});
