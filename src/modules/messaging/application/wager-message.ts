import { z } from 'zod';
import { RequestValidationError, type RequestValidationCode } from '../../../application/errors';
import { toMoney } from '../../../http/validation';
import type { WagerRequest } from '../../wagering/application/process-wager-transaction.use-case';
import { idempotencyKeySchema, wagerRequestShape } from '../../wagering/application/wager-request.schema';
import { WagerTransactionKind } from '../../wagering/domain/wager-transaction';

export const WAGER_MESSAGE_TYPE = 'WagerTransactionRequested';

/**
 * Mensagem de entrada (README §10; plano do G4, D4): envelope e `data` estritos, com as mesmas regras de campo
 * do HTTP. `messageId` vai até 128 caracteres porque também é o `MessageDeduplicationId` (limite do SQS).
 */
const wagerMessageSchema = z.strictObject({
  // ASCII visível, como o SQS aceita em MessageDeduplicationId (plano do G8, D13; revisão A B2)
  messageId: z.string().regex(/^[!-~]{1,128}$/, 'messageId: 1 a 128 caracteres ASCII visíveis, sem espaço'),
  type: z.literal(WAGER_MESSAGE_TYPE),
  occurredAt: z.iso.datetime(),
  data: z.strictObject({ ...wagerRequestShape, idempotencyKey: idempotencyKeySchema }),
});

export interface ParsedWagerMessage {
  messageId: string;
  idempotencyKey: string;
  request: WagerRequest;
}

export type WagerMessageParse =
  | { ok: true; message: ParsedWagerMessage }
  | { ok: false; code: RequestValidationCode; detail: string; messageId: string | undefined };

/** `messageId` legível mesmo num corpo inválido, para a deduplicação do envio à DLQ (ADR-011). */
function looseMessageId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const id = (value as { messageId?: unknown }).messageId;
  return typeof id === 'string' && /^[!-~]{1,128}$/.test(id) ? id : undefined;
}

export function parseWagerMessage(body: string | undefined): WagerMessageParse {
  let raw: unknown;
  try {
    raw = JSON.parse(body ?? '');
  } catch {
    return { ok: false, code: 'VALIDATION_ERROR', detail: 'corpo não é JSON', messageId: undefined };
  }
  const messageId = looseMessageId(raw);
  const data = typeof raw === 'object' && raw !== null ? (raw as { data?: unknown }).data : undefined;
  if (typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === WagerTransactionKind.Opening) {
    return { ok: false, code: 'KIND_NOT_ALLOWED', detail: 'OPENING é interno e não pode ser enviado', messageId };
  }
  const parsed = wagerMessageSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(body)'}: ${issue.message}`)
      .join('; ');
    return { ok: false, code: 'VALIDATION_ERROR', detail, messageId };
  }
  const { idempotencyKey, ...fields } = parsed.data.data;
  try {
    return {
      ok: true,
      message: {
        messageId: parsed.data.messageId,
        idempotencyKey,
        request: { ...fields, money: toMoney(fields.money, 'data.money') },
      },
    };
  } catch (error) {
    if (error instanceof RequestValidationError) return { ok: false, code: error.code, detail: error.message, messageId };
    throw error;
  }
}
