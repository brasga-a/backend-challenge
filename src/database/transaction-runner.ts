import { DriverException, type MikroORM } from '@mikro-orm/postgresql';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ApplicationError, DatabaseError, LockTimeoutError, TransientError } from '../application/errors';
import type { FinancialOptions, Repositories, TransactionRunner } from '../application/ports';
import { KeyedGate } from './keyed-gate';
import { MikroOrmInboxRepository } from '../modules/messaging/infrastructure/inbox.repository';
import { MikroOrmOutboxRepository } from '../modules/messaging/infrastructure/outbox.repository';
import { MikroOrmWagerTransactionRepository } from '../modules/wagering/infrastructure/wager-transaction.repository';
import { MikroOrmLedgerRepository, MikroOrmWalletRepository } from '../modules/wallet/infrastructure/wallet.repository';

/** Timeouts da transação financeira (ADR-001 Decision). */
export const FINANCIAL_LOCK_TIMEOUT = '2s';
export const FINANCIAL_STATEMENT_TIMEOUT = '5s';
/**
 * O servidor encerra a sessão que ficar ociosa com a transação aberta (ADR-001, R1 promovido no G8): numa
 * partição de rede, o `FOR UPDATE` da wallet é solto em 3 s em vez de ficar preso até o TCP morrer.
 */
export const FINANCIAL_IDLE_IN_TRANSACTION_TIMEOUT = '3s';

export function repositoriesFor(em: EntityManager): Repositories {
  return {
    wallets: new MikroOrmWalletRepository(em),
    ledger: new MikroOrmLedgerRepository(em),
    transactions: new MikroOrmWagerTransactionRepository(em),
    outbox: new MikroOrmOutboxRepository(em),
    inbox: new MikroOrmInboxRepository(em),
  };
}

/** SQLSTATE tem 5 caracteres [0-9A-Z] (PostgreSQL, Appendix A). */
const SQLSTATE = /^[0-9A-Z]{5}$/;
/** Mensagem fixa: a do driver pode conter SQL e valores e iria para o corpo do 503 (plano do G8, D14). */
const CONNECTION_FAILURE = 'falha de conexão com o banco';

/** Normaliza erros do driver para a aplicação decidir por SQLSTATE + constraint (sem conhecer o MikroORM). */
export function normalizeDatabaseError(error: unknown): unknown {
  if (error instanceof ApplicationError) return error;
  if (error instanceof DriverException) {
    const raw = typeof error.code === 'string' ? error.code : undefined;
    // errno de socket (ECONNRESET, EPIPE, ETIMEDOUT…) não é SQLSTATE: é queda de rede (plano do G8, D1)
    if (raw !== undefined && !SQLSTATE.test(raw)) return new TransientError(CONNECTION_FAILURE, error);
    const code = raw;
    const constraint = (error as DriverException & { constraint?: unknown }).constraint;
    if (code === '55P03') return new LockTimeoutError(error);
    return new DatabaseError(code, typeof constraint === 'string' ? constraint : undefined, error);
  }
  if (error instanceof Error && /timeout|ECONNREFUSED|ECONNRESET|Connection terminated|pool/i.test(error.message)) {
    return new TransientError(CONNECTION_FAILURE, error);
  }
  return error;
}

/** O portão espera o mesmo prazo do `lock_timeout` (2 s). */
const WALLET_GATE_TIMEOUT_MS = 2_000;

export interface TransactionRunnerOptions {
  /** `FAULT_INJECT=fail_before_commit` (só em NODE_ENV=test, design/02): falha a transação financeira antes do commit. */
  failBeforeCommit?: boolean;
}

export class MikroOrmTransactionRunner implements TransactionRunner {
  private readonly walletGate = new KeyedGate(WALLET_GATE_TIMEOUT_MS);

  constructor(
    private readonly orm: MikroORM,
    private readonly options: TransactionRunnerOptions = {},
  ) {}

  async financial<T>(work: (repos: Repositories) => Promise<T>, options: FinancialOptions = {}): Promise<T> {
    const { walletId } = options;
    if (walletId === undefined) return this.runFinancial(work);
    return this.walletGate.run(walletId, () => this.runFinancial(work));
  }

  private async runFinancial<T>(work: (repos: Repositories) => Promise<T>): Promise<T> {
    try {
      return await this.orm.em.fork().transactional(async (em) => {
        await em.execute(`SET LOCAL lock_timeout = '${FINANCIAL_LOCK_TIMEOUT}'`);
        await em.execute(`SET LOCAL statement_timeout = '${FINANCIAL_STATEMENT_TIMEOUT}'`);
        await em.execute(`SET LOCAL idle_in_transaction_session_timeout = '${FINANCIAL_IDLE_IN_TRANSACTION_TIMEOUT}'`);
        const result = await work(repositoriesFor(em));
        if (this.options.failBeforeCommit) throw new FaultInjectedError();
        return result;
      });
    } catch (error) {
      throw normalizeDatabaseError(error);
    }
  }

  async transaction<T>(work: (repos: Repositories) => Promise<T>): Promise<T> {
    try {
      return await this.orm.em.fork().transactional(async (em) => work(repositoriesFor(em)));
    } catch (error) {
      throw normalizeDatabaseError(error);
    }
  }

  async read<T>(work: (repos: Repositories) => Promise<T>): Promise<T> {
    try {
      return await work(repositoriesFor(this.orm.em.fork()));
    } catch (error) {
      throw normalizeDatabaseError(error);
    }
  }
}

/** Falha proposital do `FAULT_INJECT=fail_before_commit`; vira 503 (transitória) para o cliente reenviar. */
export class FaultInjectedError extends TransientError {
  constructor() {
    super('FAULT_INJECT=fail_before_commit');
  }
}
