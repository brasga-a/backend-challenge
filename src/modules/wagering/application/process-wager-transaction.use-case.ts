import {
  IdempotencyConflictError,
  InvariantViolationError,
  LockTimeoutError,
  TransientError,
  WalletNotFoundError,
} from '../../../application/errors';
import { classifyPersistenceError } from '../../../application/persistence-error';
import { type LockObserver, LockTiming, type MonotonicClock, PERFORMANCE_CLOCK, type Repositories, type TransactionRunner } from '../../../application/ports';
import type { Money } from '../../../shared/money';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { computeEnvelopeHash } from '../../messaging/application/envelope-hash';
import { InboxMessage } from '../../messaging/domain/inbox-message';
import { OutboxMessage } from '../../messaging/domain/outbox-message';
import { FailureCode } from '../domain/failure-code';
import { ReferenceRetryPolicy } from '../domain/reference-retry-policy';
import { computeWagerPayloadHash } from '../domain/wager-payload';
import { settleWager } from '../domain/wager-settlement';
import { WagerTransaction, type WagerTransactionKind } from '../domain/wager-transaction';
import { classifyIdempotency } from './idempotency';
import { referenceFacts, settleLockedPending } from './reference-settlement';
import type { WagerResult } from './wager-result';

/** DTO já validado na borda (HTTP/SQS), com `money` já parseado. */
export interface WagerRequest {
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: WagerTransactionKind;
  money: Money;
  referenceExternalTransactionId?: string | undefined;
}

export interface ProcessWagerCommand {
  request: WagerRequest;
  idempotencyKey: string;
  correlationId: string;
  causationId?: string | undefined;
  /** Entrada pela fila (ADR-004 Decision 1): deduplica por `(consumerName, messageId)` na mesma transação. */
  inbox?: { consumerName: string; messageId: string } | undefined;
}

/** Observação opcional (log/métrica na borda); o use case não depende de logger. */
export interface ProcessWagerObserver extends LockObserver {
  uniqueRetry?(constraint: string): void;
  reversalUniqueViolation?(): void;
  /** 23505 em `uq_tx_single_settlement`: a checagem de domínio da ADR-014 foi furada por concorrência. */
  settlementUniqueViolation?(): void;
  failed?(transactionId: string, cause: unknown): void;
  failedWriteFailed?(cause: unknown): void;
  /** Mesmo `messageId` com o mesmo hash de envelope: replay pela inbox (métrica `inbox_duplicates_total` no G6). */
  inboxDuplicate?(messageId: string): void;
}

interface Hashes {
  payloadHash: string;
  /** Só quando há inbox. */
  envelopeHash: string | undefined;
}

type AttemptOutcome = { type: 'DONE'; result: WagerResult } | { type: 'RETRY'; error: unknown };

/**
 * design/01 § ProcessWagerTransactionUseCase. Entrada única para HTTP e SQS.
 *
 * Numa transação financeira (fork novo, lock_timeout 2s, statement_timeout 5s):
 *   1. wallet FOR UPDATE (primeira leitura) → ausente: WALLET_NOT_FOUND, nada persiste;
 *   1b. se veio da fila: inbox sob o lock, com hash de envelope (ADR-004 Decision 1);
 *   2. idempotência sob o lock (ADR-004 Decision 5);
 *   3. referência + alreadyReversed → settleWager (puro);
 *   4. INSERT tx → INSERT ledger → UPDATE wallet WHERE version → INSERT outbox.
 * Fora dela: 23505 tratado reexecuta uma vez em fork novo; invariante grava FAILED numa transação nova.
 */
export class ProcessWagerTransactionUseCase {
  constructor(
    private readonly runner: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly retryPolicy: ReferenceRetryPolicy = ReferenceRetryPolicy.DEFAULT,
    private readonly observer: ProcessWagerObserver = {},
    private readonly monotonic: MonotonicClock = PERFORMANCE_CLOCK,
  ) {}

  async execute(cmd: ProcessWagerCommand): Promise<WagerResult> {
    const business = { ...cmd.request, money: cmd.request.money.toJSON() };
    const hashes: Hashes = {
      payloadHash: computeWagerPayloadHash(business),
      envelopeHash: cmd.inbox ? computeEnvelopeHash(cmd.idempotencyKey, business) : undefined,
    };

    const first = await this.attempt(cmd, hashes);
    if (first.type === 'DONE') return first.result;

    // uma única reexecução, em fork novo, recalculando tudo (ADR-004 Decision 6; ADR-007)
    const second = await this.attempt(cmd, hashes);
    if (second.type === 'DONE') return second.result;
    throw new TransientError('violação de unicidade repetida após a reexecução', second.error);
  }

  private async attempt(cmd: ProcessWagerCommand, hashes: Hashes): Promise<AttemptOutcome> {
    const { payloadHash } = hashes;
    // construída fora da transação: validação pura, sem I/O; id novo a cada tentativa
    const candidate = this.newTransaction(cmd, payloadHash);
    const timing = new LockTiming(this.monotonic, this.observer);
    try {
      const result = await this.runner.financial((repos) => this.process(repos, cmd, hashes, candidate, timing), {
        walletId: cmd.request.walletId,
      });
      timing.released();
      return { type: 'DONE', result };
    } catch (error) {
      timing.released();
      const action = classifyPersistenceError(error);
      switch (action.type) {
        case 'RETRY_ONCE':
          this.observer.uniqueRetry?.(action.constraint);
          return { type: 'RETRY', error };
        case 'ALREADY_REVERSED_RETRY':
          this.observer.reversalUniqueViolation?.();
          return { type: 'RETRY', error };
        case 'ALREADY_SETTLED_RETRY':
          this.observer.settlementUniqueViolation?.();
          return { type: 'RETRY', error };
        case 'LOCK_TIMEOUT':
          this.observer.lockTimeout?.();
          throw error instanceof LockTimeoutError ? error : new LockTimeoutError(error);
        case 'TRANSIENT':
          throw error instanceof TransientError ? error : new TransientError('falha transitória do banco', error);
        case 'INVARIANT':
          return { type: 'DONE', result: await this.recordFailed(cmd, payloadHash, error) };
        case 'UNKNOWN':
          throw error;
      }
    }
  }

  private async process(
    repos: Repositories,
    cmd: ProcessWagerCommand,
    hashes: Hashes,
    tx: WagerTransaction,
    timing: LockTiming,
  ): Promise<WagerResult> {
    const { request } = cmd;
    const { payloadHash } = hashes;
    const wallet = await timing.lock(() => repos.wallets.lockById(request.walletId));
    if (!wallet) throw new WalletNotFoundError(request.walletId);
    // dono da wallet (ADR-006; decisão do arquiteto no G8): outro provider recebe a mesma resposta de inexistente,
    // sem persistir nada; o primeiro provider vira o dono na mesma transação da operação
    const claim = wallet.claimFor(request.providerId);
    if (claim === 'FOREIGN') throw new WalletNotFoundError(request.walletId);
    if (claim === 'CLAIMED') await repos.wallets.saveOwner(wallet);

    // 1b. inbox sob o lock da wallet (ADR-004 Decision 1; design/01 passo 2)
    const inbox = cmd.inbox;
    if (inbox) {
      const envelopeHash = hashes.envelopeHash;
      if (envelopeHash === undefined) throw new InvariantViolationError('hash de envelope ausente com inbox');
      const inserted = await repos.inbox.insertIfAbsent(
        InboxMessage.receive({ ...inbox, payloadHash: envelopeHash, receivedAt: this.clock.now() }),
      );
      if (!inserted) {
        const stored = await repos.inbox.findHash(inbox.consumerName, inbox.messageId);
        if (stored !== envelopeHash) {
          throw new IdempotencyConflictError(`messageId ${inbox.messageId} já recebido com outro conteúdo ou outra key`);
        }
        const previous = await repos.transactions.findByKey(request.providerId, cmd.idempotencyKey);
        if (!previous) {
          throw new InvariantViolationError(`inbox ${inbox.messageId} existe com o mesmo hash, mas a transação não`);
        }
        this.observer.inboxDuplicate?.(inbox.messageId);
        return { transaction: previous, idempotentReplay: true };
      }
    }
    const markInbox = async () => {
      if (inbox) await repos.inbox.markProcessed(inbox.consumerName, inbox.messageId, this.clock.now());
    };

    // sequencial: uma conexão por transação
    const byKey = await repos.transactions.findByKey(request.providerId, cmd.idempotencyKey);
    const byExt = await repos.transactions.findByExternal(request.providerId, request.externalTransactionId);
    const idem = classifyIdempotency(byKey, byExt, payloadHash);
    if (idem.type === 'CONFLICT') throw new IdempotencyConflictError(idem.reason);
    if (idem.type === 'REPLAY') {
      await markInbox(); // replay por messageId novo também grava processed_at (ADR-004 Decision 1)
      return { transaction: idem.tx, idempotentReplay: true };
    }

    const reference =
      request.referenceExternalTransactionId === undefined
        ? undefined
        : await repos.transactions.findByExternal(request.providerId, request.referenceExternalTransactionId);

    // ADR-009 nos dois caminhos (plano do G8, D12; revisão A M2): com a referência já resolvida, as pendentes
    // mais antigas da mesma referência são decididas antes desta, para a primeira recebida vencer
    if (reference?.isTerminal()) {
      const deps = { clock: this.clock, ids: this.ids, retryPolicy: this.retryPolicy };
      for (const sibling of await repos.transactions.lockOlderPendingSiblings(tx)) {
        await settleLockedPending(repos, sibling, wallet, deps);
      }
    }
    const facts = await referenceFacts(repos, tx, reference);

    const expectedVersion = wallet.version;
    const outcome = settleWager({
      tx,
      wallet,
      reference: reference ?? null,
      referenceAlreadyReversed: facts.alreadyReversed,
      referenceAlreadySettled: facts.alreadySettled,
      now: this.clock.now(),
      ids: this.ids,
      retryPolicy: this.retryPolicy,
      correlationId: cmd.correlationId,
      causationId: cmd.causationId,
    });

    // ordem fixa: a FK ledger → tx é imediata (R06)
    await repos.transactions.insert(tx);
    if (outcome.ledgerEntry) {
      await repos.ledger.insert(outcome.ledgerEntry);
      await repos.wallets.updateBalance(wallet, expectedVersion);
    }
    await repos.outbox.insertMany(outcome.events.map((event) => OutboxMessage.enqueue(event)));
    await markInbox();
    return { transaction: tx, idempotentReplay: false };
  }

  /**
   * ADR-010 §3: a transação financeira já sofreu rollback; grava a operação como FAILED numa transação nova,
   * sem ledger, sem saldo e sem evento. Se essa gravação falhar, responde 500 sem transactionId.
   */
  private async recordFailed(cmd: ProcessWagerCommand, payloadHash: string, cause: unknown): Promise<WagerResult> {
    const tx = this.newTransaction(cmd, payloadHash);
    tx.fail(FailureCode.InternalInvariantViolation);
    try {
      await this.runner.transaction((repos) => repos.transactions.insert(tx));
    } catch (writeError) {
      this.observer.failedWriteFailed?.(writeError);
      throw new InvariantViolationError('violação de invariante; a gravação de FAILED também falhou', cause);
    }
    this.observer.failed?.(tx.id, cause);
    return { transaction: tx, idempotentReplay: false };
  }

  private newTransaction(cmd: ProcessWagerCommand, payloadHash: string): WagerTransaction {
    const r = cmd.request;
    return WagerTransaction.create({
      id: this.ids.next(),
      providerId: r.providerId,
      externalTransactionId: r.externalTransactionId,
      idempotencyKey: cmd.idempotencyKey,
      payloadHash,
      walletId: r.walletId,
      playerId: r.playerId,
      roundId: r.roundId,
      gameId: r.gameId,
      kind: r.kind,
      money: r.money,
      referenceExternalTransactionId: r.referenceExternalTransactionId,
      createdAt: this.clock.now(),
    });
  }
}
