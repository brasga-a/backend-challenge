import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { z } from 'zod';
import { RequestValidationError } from '../../../application/errors';
import { correlationIdOf } from '../../../http/correlation';
import { headerValue, type HttpRequest, type HttpResponse } from '../../../http/http-types';
import { moneySchema, parseOrThrow, parseUuidParam, toMoney } from '../../../http/validation';
import { ProcessWagerTransactionUseCase } from '../application/process-wager-transaction.use-case';
import { TransactionQueries } from '../application/transaction-queries';
import { toHttpResult } from '../application/wager-result';
import { WagerTransactionKind } from '../domain/wager-transaction';
import { toWagerTransactionDto } from './wager-transaction.dto';

const SUBMITTABLE_KINDS = [
  WagerTransactionKind.Bet,
  WagerTransactionKind.Win,
  WagerTransactionKind.Loss,
  WagerTransactionKind.Refund,
  WagerTransactionKind.Rollback,
] as const;

const text = (max: number) => z.string().min(1).max(max);

/** spec/03 POST /wagering/transactions: campos desconhecidos → 400 (strict). */
const wagerBody = z.strictObject({
  providerId: text(100),
  externalTransactionId: text(200),
  playerId: z.uuid(),
  walletId: z.uuid(),
  roundId: text(200),
  gameId: text(200),
  kind: z.enum(SUBMITTABLE_KINDS),
  money: moneySchema,
  referenceExternalTransactionId: text(200).optional(),
});

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

@Controller()
export class WageringController {
  constructor(
    @Inject(ProcessWagerTransactionUseCase) private readonly processWager: ProcessWagerTransactionUseCase,
    @Inject(TransactionQueries) private readonly queries: TransactionQueries,
  ) {}

  @Post('wagering/transactions')
  async submit(@Body() body: unknown, @Req() req: HttpRequest, @Res({ passthrough: true }) res: HttpResponse) {
    const idempotencyKey = headerValue(req, IDEMPOTENCY_HEADER);
    if (idempotencyKey === undefined || idempotencyKey.length === 0) {
      throw new RequestValidationError('header Idempotency-Key é obrigatório', 'IDEMPOTENCY_KEY_REQUIRED');
    }
    if (idempotencyKey.length > 200) {
      throw new RequestValidationError('Idempotency-Key deve ter de 1 a 200 caracteres');
    }
    // OPENING é interno (INV-S04): código próprio, antes da validação geral do kind
    if (typeof body === 'object' && body !== null && (body as { kind?: unknown }).kind === WagerTransactionKind.Opening) {
      throw new RequestValidationError('OPENING é interno e não pode ser enviado', 'KIND_NOT_ALLOWED');
    }
    const input = parseOrThrow(wagerBody, body);
    const correlationId = correlationIdOf(req);

    const result = await this.processWager.execute({
      request: { ...input, money: toMoney(input.money, 'money') },
      idempotencyKey,
      correlationId,
    });

    const http = toHttpResult(result);
    res.status(http.status);
    if (http.kind === 'result') return http.body;
    return {
      error: {
        code: http.code,
        message: 'violação de invariante interna; a transação foi registrada como FAILED',
        retryable: false,
        correlationId,
      },
      transactionId: http.transactionId,
      idempotentReplay: http.idempotentReplay,
    };
  }

  @Get('wagering/transactions/:transactionId')
  async getById(@Param('transactionId') transactionId: string) {
    return toWagerTransactionDto(await this.queries.getById(parseUuidParam(transactionId, 'transactionId')));
  }

  @Get('providers/:providerId/wagering/transactions/:externalTransactionId')
  async getByExternal(@Param('providerId') providerId: string, @Param('externalTransactionId') externalTransactionId: string) {
    return toWagerTransactionDto(await this.queries.getByExternal(providerId, externalTransactionId));
  }
}
