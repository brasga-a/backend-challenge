import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { correlationIdOf } from '../../../http/correlation';
import type { HttpRequest } from '../../../http/http-types';
import { moneySchema, parseOrThrow, parseUuidParam, toMoney } from '../../../http/validation';
import { Roles } from '../../auth/http/auth.decorators';
import { CreateWalletUseCase } from '../application/create-wallet.use-case';
import { ReconcileWalletUseCase } from '../application/reconcile-wallet.use-case';
import { parseLedgerLimit } from '../application/ledger-cursor';
import { WalletQueries } from '../application/wallet-queries';
import { toCreatedWalletDto, toLedgerEntryDto, toReconciliationDto, toWalletDto } from './wallet.dto';

const createWalletBody = z.strictObject({ playerId: z.uuid(), initialBalance: moneySchema });
const ledgerQuery = z.strictObject({ cursor: z.string().optional(), limit: z.string().optional() });

/** spec/03 — rotas de operador (ADR-006: wallet e ledger só `operator`). */
@Controller('wallets')
@Roles('operator')
export class WalletController {
  constructor(
    @Inject(CreateWalletUseCase) private readonly createWallet: CreateWalletUseCase,
    @Inject(WalletQueries) private readonly queries: WalletQueries,
    @Inject(ReconcileWalletUseCase) private readonly reconcile: ReconcileWalletUseCase,
  ) {}

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: HttpRequest) {
    const input = parseOrThrow(createWalletBody, body);
    const { wallet } = await this.createWallet.execute({
      playerId: input.playerId,
      initialBalance: toMoney(input.initialBalance, 'initialBalance'),
      correlationId: correlationIdOf(req),
    });
    return toCreatedWalletDto(wallet);
  }

  @Get(':walletId')
  async get(@Param('walletId') walletId: string) {
    return toWalletDto(await this.queries.getWallet(parseUuidParam(walletId, 'walletId')));
  }

  /** README §9; spec/03: 200 mesmo com divergência (D13); corpo ignorado; não corrige nada. */
  @Post(':walletId/reconciliation')
  @HttpCode(200)
  async reconciliation(@Param('walletId') walletId: string) {
    return toReconciliationDto(await this.reconcile.execute(parseUuidParam(walletId, 'walletId')));
  }

  @Get(':walletId/ledger')
  async ledger(@Param('walletId') walletId: string, @Query() query: unknown) {
    const q = parseOrThrow(ledgerQuery, query);
    const page = await this.queries.listLedger(parseUuidParam(walletId, 'walletId'), {
      cursor: q.cursor,
      limit: parseLedgerLimit(q.limit),
    });
    return { items: page.items.map(toLedgerEntryDto), nextCursor: page.nextCursor };
  }
}
