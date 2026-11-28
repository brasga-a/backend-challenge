import { DatabaseError, WalletAlreadyExistsError } from '../../../application/errors';
import type { TransactionRunner } from '../../../application/ports';
import { WalletBalanceChanged, WagerTransactionProcessed } from '../../messaging/domain/events/wagering-events';
import { OutboxMessage } from '../../messaging/domain/outbox-message';
import { canonicalHash } from '../../../shared/canonical-json';
import type { Money } from '../../../shared/money';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { WagerTransaction, WagerTransactionKind } from '../../wagering/domain/wager-transaction';
import { Wallet } from '../domain/wallet';

export interface CreateWalletCommand {
  playerId: string;
  initialBalance: Money;
  correlationId: string;
}

export interface CreateWalletResult {
  wallet: Wallet;
  /** Presente só quando o saldo inicial é > 0 (transação interna OPENING). */
  openingTransaction: WagerTransaction | undefined;
}

export const UQ_WALLET_PLAYER_CURRENCY = 'uq_wallet_player_currency';

/**
 * design/01 § CreateWalletUseCase: uma transação.
 * - saldo > 0: wallet + tx OPENING PROCESSED + ledger CREDIT v1 + outbox (Processed + BalanceChanged);
 * - saldo = 0: só a wallet, em version 1.
 * Ordem de escrita: wallet → tx → ledger → outbox (FKs imediatas).
 */
export class CreateWalletUseCase {
  constructor(
    private readonly runner: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(cmd: CreateWalletCommand): Promise<CreateWalletResult> {
    const now = this.clock.now();
    const walletId = this.ids.next();
    const positive = !cmd.initialBalance.isZero();
    const opening = positive ? { transactionId: this.ids.next(), ledgerEntryId: this.ids.next() } : undefined;

    const { wallet, openingEntry } = Wallet.open({
      id: walletId,
      playerId: cmd.playerId,
      initialBalance: cmd.initialBalance,
      now,
      ...(opening ? { opening } : {}),
    });

    let openingTransaction: WagerTransaction | undefined;
    const outbox: OutboxMessage[] = [];
    if (opening && openingEntry) {
      openingTransaction = WagerTransaction.createOpening({
        id: opening.transactionId,
        walletId,
        playerId: cmd.playerId,
        money: cmd.initialBalance,
        payloadHash: canonicalHash({
          kind: WagerTransactionKind.Opening,
          walletId,
          playerId: cmd.playerId,
          money: cmd.initialBalance.toJSON(),
        }),
        createdAt: now,
      });
      openingTransaction.markProcessed(undefined, now, wallet.balance);
      const ctx = () => ({ eventId: this.ids.next(), correlationId: cmd.correlationId, occurredAt: now });
      outbox.push(
        OutboxMessage.enqueue(WagerTransactionProcessed.from(openingTransaction, ctx())),
        OutboxMessage.enqueue(WalletBalanceChanged.from(wallet, openingEntry, ctx())),
      );
    }

    try {
      await this.runner.transaction(async (repos) => {
        await repos.wallets.insert(wallet);
        if (openingTransaction && openingEntry) {
          await repos.transactions.insert(openingTransaction);
          await repos.ledger.insert(openingEntry);
          await repos.outbox.insertMany(outbox);
        }
      });
    } catch (error) {
      if (error instanceof DatabaseError && error.sqlState === '23505' && error.constraint === UQ_WALLET_PLAYER_CURRENCY) {
        throw new WalletAlreadyExistsError();
      }
      throw error;
    }
    return { wallet, openingTransaction };
  }
}
