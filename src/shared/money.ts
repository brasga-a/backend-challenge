import { CurrencyMismatchError, InvalidMoneyError } from './errors';

/** DTO de contrato — string decimal com escala fixa de 2 casas. */
export interface MoneyProps {
  amount: string;
  currency: string;
}

/** Contrato de entrada: não-negativo, exatamente 2 casas, sem zeros à esquerda, até 16 dígitos inteiros. */
const INPUT_AMOUNT = /^(0|[1-9]\d{0,15})\.\d{2}$/;
/** Valores persistidos (numeric(20,2)): até 18 dígitos inteiros, sinal permitido. */
const STORED_AMOUNT = /^-?(0|[1-9]\d{0,17})\.\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const SCALE = 100n;

/**
 * Valor monetário imutável e exato. Estado interno em unidades menores (`bigint`), escala 2.
 * Nunca usa `number`. Nunca arredonda — entradas fora da escala são rejeitadas (ADR-003).
 */
export class Money {
  private constructor(
    private readonly minor: bigint,
    public readonly currency: string,
  ) {
    Object.freeze(this);
  }

  /** Contrato de entrada (API/fila). Rejeita negativos, notação científica, NaN, Infinity, vazio e escala ≠ 2. */
  static from(props: MoneyProps): Money {
    if (props === null || typeof props !== 'object') {
      throw new InvalidMoneyError('money must be an object { amount, currency }');
    }
    const { amount, currency } = props;
    if (typeof amount !== 'string' || !INPUT_AMOUNT.test(amount)) {
      throw new InvalidMoneyError(
        `invalid amount ${JSON.stringify(amount)}: expected non-negative decimal string with exactly 2 decimals`,
      );
    }
    Money.assertCurrencyCode(currency);
    return new Money(Money.parseMinor(amount), currency);
  }

  /** Reidratação a partir da persistência (numeric(20,2) chega como string). */
  static fromStored(amount: string, currency: string): Money {
    if (typeof amount !== 'string' || !STORED_AMOUNT.test(amount)) {
      throw new InvalidMoneyError(`invalid stored amount ${JSON.stringify(amount)}`);
    }
    Money.assertCurrencyCode(currency);
    return new Money(Money.parseMinor(amount), currency);
  }

  static zero(currency: string): Money {
    Money.assertCurrencyCode(currency);
    return new Money(0n, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minor + other.minor, this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.minor - other.minor, this.currency);
  }

  negate(): Money {
    return new Money(-this.minor, this.currency);
  }

  isZero(): boolean {
    return this.minor === 0n;
  }

  isPositive(): boolean {
    return this.minor > 0n;
  }

  isNegative(): boolean {
    return this.minor < 0n;
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.minor < other.minor;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.minor === other.minor;
  }

  hasCurrency(currency: string): boolean {
    return this.currency === currency;
  }

  toJSON(): MoneyProps {
    return { amount: this.toString(), currency: this.currency };
  }

  /** Sempre 2 casas: "25.00", "-0.50". */
  toString(): string {
    const negative = this.minor < 0n;
    const abs = negative ? -this.minor : this.minor;
    const integer = abs / SCALE;
    const cents = (abs % SCALE).toString().padStart(2, '0');
    return `${negative ? '-' : ''}${integer.toString()}.${cents}`;
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }

  private static assertCurrencyCode(currency: unknown): asserts currency is string {
    if (typeof currency !== 'string' || !CURRENCY.test(currency)) {
      throw new InvalidMoneyError(`invalid currency ${JSON.stringify(currency)}: expected ISO-4217 code`);
    }
  }

  private static parseMinor(amount: string): bigint {
    const negative = amount.startsWith('-');
    const unsigned = negative ? amount.slice(1) : amount;
    const [integer = '0', cents = '00'] = unsigned.split('.');
    const minor = BigInt(integer) * SCALE + BigInt(cents);
    return negative ? -minor : minor;
  }
}
