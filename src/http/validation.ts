import { z } from 'zod';
import { RequestValidationError, type RequestValidationCode } from '../application/errors';
import { Money } from '../shared/money';

/** Valida com zod; falha → 400 com o código pedido (padrão VALIDATION_ERROR) e a lista de problemas. */
export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown, code: RequestValidationCode = 'VALIDATION_ERROR'): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const detail = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(body)'}: ${issue.message}`)
      .join('; ');
    throw new RequestValidationError(detail, code);
  }
  return result.data;
}

/** `Money` no contrato: objeto estrito; o conteúdo é validado por `Money.from` (→ INVALID_MONEY). */
export const moneySchema = z.strictObject({ amount: z.unknown(), currency: z.unknown() });

export function toMoney(raw: z.output<typeof moneySchema>, field: string): Money {
  try {
    return Money.from(raw as { amount: string; currency: string });
  } catch (error) {
    throw new RequestValidationError(`${field}: ${error instanceof Error ? error.message : 'valor inválido'}`, 'INVALID_MONEY');
  }
}

export const uuidSchema = z.uuid();

export function parseUuidParam(value: string, name: string): string {
  const result = uuidSchema.safeParse(value);
  if (!result.success) throw new RequestValidationError(`${name}: uuid inválido`);
  return result.data;
}
