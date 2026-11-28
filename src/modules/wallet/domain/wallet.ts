import { CurrencyMismatchError, InvalidWalletError } from '../../../shared/errors';
import { Money } from '../../../shared/money';
import { LedgerDirection, WalletLedgerEntry } from './ledger-entry';

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** Provider dono (ADR-006 § Dono da wallet): o primeiro que operou. Ausente até a 1ª operação. */
  ownerProviderId?: string | undefined;
}

/** Resultado de `claimFor`: o provider já era o dono, passou a ser agora, ou a wallet é de outro. */
export type WalletClaim = 'OWNER' | 'CLAIMED' | 'FOREIGN';

/** Contexto de uma movimentação: qual transação a causa e o id do lançamento a criar. */
export interface MovementContext {
  transactionId: string;
  ledgerEntryId: string;
  at: Date;
}

export interface OpenWalletProps {
  id: string;
  playerId: string;
  initialBalance: Money;
  now: Date;
  /** Obrigatório quando initialBalance > 0 (transação interna OPENING). */
  opening?: { transactionId: string; ledgerEntryId: string };
}

export type DebitResult =
  | { ok: true; entry: WalletLedgerEntry }
  | { ok: false; reason: 'INSUFFICIENT_FUNDS' };

/** Maior saldo que cabe em `numeric(20,2)`. */
export const MAX_BALANCE_AMOUNT = '999999999999999999.99';

/**
 * Aggregate root. Saldo só muda por `debit`/`credit`, que sempre devolvem o lançamento
 * correspondente — saldo e ledger nascem juntos (INV-F03).
 * `version` começa em 1 e só incrementa quando o saldo muda (INV-F14).
 */
export class Wallet {
  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    public readonly createdAt: Date,
    private _updatedAt: Date,
    private _ownerProviderId: string | undefined = undefined,
  ) {}

  static open(props: OpenWalletProps): { wallet: Wallet; openingEntry: WalletLedgerEntry | undefined } {
    const { initialBalance } = props;
    if (initialBalance.isNegative()) {
      throw new InvalidWalletError('initial balance must not be negative');
    }
    const at = new Date(props.now.getTime());
    const wallet = new Wallet(props.id, props.playerId, initialBalance.currency, initialBalance, 1, at, at);

    if (initialBalance.isZero()) {
      return { wallet, openingEntry: undefined };
    }
    if (!props.opening) {
      throw new InvalidWalletError('opening transaction is required when initial balance is positive');
    }
    const openingEntry = WalletLedgerEntry.create({
      id: props.opening.ledgerEntryId,
      walletId: wallet.id,
      transactionId: props.opening.transactionId,
      walletVersion: 1, // a criação já é a versão 1
      direction: LedgerDirection.Credit,
      money: initialBalance,
      balanceBefore: Money.zero(initialBalance.currency),
      balanceAfter: initialBalance,
      createdAt: at,
    });
    return { wallet, openingEntry };
  }

  /** Reconstrução a partir da persistência — não revalida transições. */
  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      new Date(state.createdAt.getTime()),
      new Date(state.updatedAt.getTime()),
      state.ownerProviderId,
    );
  }

  get balance(): Money {
    return this._balance;
  }

  get version(): number {
    return this._version;
  }

  get updatedAt(): Date {
    return new Date(this._updatedAt.getTime());
  }

  get ownerProviderId(): string | undefined {
    return this._ownerProviderId;
  }

  /**
   * Dono da wallet (ADR-006; decisão do arquiteto no G8): o primeiro provider que opera a wallet passa a ser o
   * dono; outro provider não a enxerga (`WALLET_NOT_FOUND`). Chamado sob o `FOR UPDATE` da wallet. Não muda
   * `version` (que só conta mudanças de saldo, INV-F14).
   */
  claimFor(providerId: string): WalletClaim {
    if (this._ownerProviderId === undefined) {
      this._ownerProviderId = providerId;
      return 'CLAIMED';
    }
    return this._ownerProviderId === providerId ? 'OWNER' : 'FOREIGN';
  }

  canDebit(money: Money): boolean {
    this.assertSameCurrency(money);
    return !this._balance.isLessThan(money);
  }

  /**
   * O saldo é `numeric(20,2)`: o crédito que passaria de `999999999999999999.99` estouraria a coluna (22003).
   * É limite do sistema, decidido no domínio antes do UPDATE (plano do G8, D3; ADR-003 R2).
   */
  canCredit(money: Money): boolean {
    this.assertSameCurrency(money);
    return !Money.fromStored(MAX_BALANCE_AMOUNT, this.currency).isLessThan(this._balance.add(money));
  }

  /** Debita se houver saldo; caso contrário devolve rejeição sem alterar estado. */
  debit(money: Money, ctx: MovementContext): DebitResult {
    this.assertSameCurrency(money);
    if (this._balance.isLessThan(money)) {
      return { ok: false, reason: 'INSUFFICIENT_FUNDS' };
    }
    const entry = this.apply(LedgerDirection.Debit, money, ctx);
    return { ok: true, entry };
  }

  credit(money: Money, ctx: MovementContext): WalletLedgerEntry {
    this.assertSameCurrency(money);
    return this.apply(LedgerDirection.Credit, money, ctx);
  }

  /** O lançamento é criado (e validado) antes de qualquer mutação: falhou → estado intacto. */
  private apply(direction: LedgerDirection, money: Money, ctx: MovementContext): WalletLedgerEntry {
    const before = this._balance;
    const after = direction === LedgerDirection.Credit ? before.add(money) : before.subtract(money);
    const nextVersion = this._version + 1;

    const entry = WalletLedgerEntry.create({
      id: ctx.ledgerEntryId,
      walletId: this.id,
      transactionId: ctx.transactionId,
      walletVersion: nextVersion,
      direction,
      money,
      balanceBefore: before,
      balanceAfter: after,
      createdAt: ctx.at,
    });

    this._balance = after;
    this._version = nextVersion;
    this._updatedAt = new Date(ctx.at.getTime());
    return entry;
  }

  private assertSameCurrency(money: Money): void {
    if (!money.hasCurrency(this.currency)) {
      throw new CurrencyMismatchError(this.currency, money.currency);
    }
  }
}
