import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { RequestValidationError } from '../../../application/errors';
import { correlationIdOf } from '../../../http/correlation';
import { headerValue, type HttpRequest, type HttpResponse } from '../../../http/http-types';
import { parseOrThrow, parseUuidParam, toMoney } from '../../../http/validation';
import { ProcessWagerTransactionUseCase } from '../application/process-wager-transaction.use-case';
import { TransactionQueries } from '../application/transaction-queries';
import { assertActsAsProvider, readScopeOf } from '../../auth/application/authorization';
import { Roles } from '../../auth/http/auth.decorators';
import { principalOf } from '../../auth/http/principal';
import { toHttpResult } from '../application/wager-result';
import { wagerRequestSchema } from '../application/wager-request.schema';
import { WagerTransactionKind } from '../domain/wager-transaction';
import { toWagerTransactionDto } from './wager-transaction.dto';

/** spec/03 POST /wagering/transactions: campos desconhecidos → 400 (strict). */
const wagerBody = wagerRequestSchema;

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

@Controller()
export class WageringController {
  constructor(
    @Inject(ProcessWagerTransactionUseCase) private readonly processWager: ProcessWagerTransactionUseCase,
    @Inject(TransactionQueries) private readonly queries: TransactionQueries,
  ) {}

  /** Só `provider`, e o `providerId` do corpo precisa ser o do token (ADR-006; ownership depois do zod, D5). */
  @Post('wagering/transactions')
  @Roles('provider')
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
    const money = toMoney(input.money, 'money');
    // ownership só depois de toda a validação do corpo (plano do G5, D5)
    assertActsAsProvider(principalOf(req), input.providerId);
    const correlationId = correlationIdOf(req);

    const result = await this.processWager.execute({
      request: { ...input, money },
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

  /** `operator` lê tudo; `provider` só as próprias, de outro → 404 (ADR-006, política de leitura). */
  @Get('wagering/transactions/:transactionId')
  @Roles('provider', 'operator')
  async getById(@Param('transactionId') transactionId: string, @Req() req: HttpRequest) {
    const scope = readScopeOf(principalOf(req));
    return toWagerTransactionDto(await this.queries.getById(parseUuidParam(transactionId, 'transactionId'), scope));
  }

  @Get('providers/:providerId/wagering/transactions/:externalTransactionId')
  @Roles('provider', 'operator')
  async getByExternal(
    @Param('providerId') providerId: string,
    @Param('externalTransactionId') externalTransactionId: string,
    @Req() req: HttpRequest,
  ) {
    const scope = readScopeOf(principalOf(req));
    return toWagerTransactionDto(await this.queries.getByExternal(providerId, externalTransactionId, scope));
  }
}
