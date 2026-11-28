import { Money } from '../../src/shared/money';
import type { IdGenerator } from '../../src/shared/ports';
import { Wallet } from '../../src/modules/wallet/domain/wallet';
import { ReferenceRetryPolicy } from '../../src/modules/wagering/domain/reference-retry-policy';
import { computeWagerPayloadHash } from '../../src/modules/wagering/domain/wager-payload';
import { WagerTransaction, WagerTransactionKind } from '../../src/modules/wagering/domain/wager-transaction';
import { settleWager, type SettlementOutcome } from '../../src/modules/wagering/domain/wager-settlement';

export const T0 = new Date('2026-07-29T15:00:00.000Z');
export const PLAYER = '0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1';
export const WALLET = '0192f291-27dd-7d3f-8071-5f8685deef37';

export const brl = (amount: string): Money => Money.from({ amount, currency: 'BRL' });

export class SequentialIds implements IdGenerator {
  private n = 0;
  constructor(private readonly prefix = 'id') {}
  next(): string {
    this.n += 1;
    return `${this.prefix}-${this.n}`;
  }
}

export function openWallet(amount: string, ids: IdGenerator = new SequentialIds('w')): Wallet {
  const { wallet } = Wallet.open({
    id: WALLET,
    playerId: PLAYER,
    initialBalance: brl(amount),
    now: T0,
    opening: { transactionId: ids.next(), ledgerEntryId: ids.next() },
  });
  return wallet;
}

export interface TxOverrides {
  externalTransactionId?: string;
  kind?: WagerTransactionKind;
  amount?: string;
  currency?: string;
  roundId?: string;
  playerId?: string;
  walletId?: string;
  providerId?: string;
  ref?: string;
  createdAt?: Date;
}

let txCounter = 0;
export function makeTx(o: TxOverrides = {}): WagerTransaction {
  txCounter += 1;
  const providerId = o.providerId ?? 'provider-a';
  const externalTransactionId = o.externalTransactionId ?? `ext-${txCounter}`;
  const money = Money.from({ amount: o.amount ?? '25.00', currency: o.currency ?? 'BRL' });
  const base = {
    providerId,
    externalTransactionId,
    playerId: o.playerId ?? PLAYER,
    walletId: o.walletId ?? WALLET,
    roundId: o.roundId ?? 'round-987',
    gameId: 'fortune-chimp',
    kind: o.kind ?? WagerTransactionKind.Bet,
    referenceExternalTransactionId: o.ref,
  };
  return WagerTransaction.create({
    ...base,
    id: `tx-${externalTransactionId}`,
    idempotencyKey: `${providerId}:${externalTransactionId}`,
    payloadHash: computeWagerPayloadHash({ ...base, money: money.toJSON() }),
    money,
    createdAt: o.createdAt ?? T0,
  });
}

export const FAST_RETRY = ReferenceRetryPolicy.of({ baseDelayMs: 10, maxDelayMs: 100, maxAttempts: 3, ttlMs: 60_000 });

export function settle(
  tx: WagerTransaction,
  wallet: Wallet,
  opts: { reference?: WagerTransaction | null; alreadyReversed?: boolean; alreadySettled?: boolean; now?: Date; ids?: IdGenerator } = {},
): SettlementOutcome {
  return settleWager({
    tx,
    wallet,
    reference: opts.reference ?? null,
    referenceAlreadyReversed: opts.alreadyReversed ?? false,
    referenceAlreadySettled: opts.alreadySettled ?? false,
    now: opts.now ?? T0,
    ids: opts.ids ?? new SequentialIds('s'),
    retryPolicy: FAST_RETRY,
    correlationId: 'corr-1',
  });
}
