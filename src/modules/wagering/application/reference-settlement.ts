import type { Repositories } from '../../../application/ports';
import type { Clock, IdGenerator } from '../../../shared/ports';
import { OutboxMessage } from '../../messaging/domain/outbox-message';
import type { Wallet } from '../../wallet/domain/wallet';
import type { ReferenceRetryPolicy } from '../domain/reference-retry-policy';
import { settleWager } from '../domain/wager-settlement';
import { type WagerTransaction, WagerTransactionKind } from '../domain/wager-transaction';

/** O que a política precisa saber da referência, consultado sob o lock da wallet (ADR-007, ADR-014). */
export interface ReferenceFacts {
  alreadyReversed: boolean;
  alreadySettled: boolean;
}

export async function referenceFacts(
  repos: Repositories,
  tx: WagerTransaction,
  reference: WagerTransaction | undefined,
): Promise<ReferenceFacts> {
  if (reference === undefined) return { alreadyReversed: false, alreadySettled: false };
  const alreadyReversed =
    tx.isReversal() || tx.isSettlement() ? await repos.transactions.hasProcessedReversal(reference.id) : false;
  // resultado: qualquer WIN/LOSS PROCESSED conta (ADR-014); reversão da BET: só o resultado ainda não desfeito por
  // ROLLBACK (ADR-007 R1, decisão do arquiteto no G8)
  let alreadySettled = false;
  if (tx.isSettlement()) alreadySettled = await repos.transactions.hasProcessedSettlement(reference.id);
  else if (tx.isReversal() && reference.kind === WagerTransactionKind.Bet) {
    alreadySettled = await repos.transactions.hasActiveSettlement(reference.id);
  }
  return { alreadyReversed, alreadySettled };
}

export interface PendingSettlerDeps {
  clock: Clock;
  ids: IdGenerator;
  retryPolicy: ReferenceRetryPolicy;
}

/**
 * Resolve uma pendência (`PENDING_REFERENCE`) já travada, com a wallet já travada pelo chamador: decide pela
 * política e grava UPDATE da tx, ledger, saldo e outbox. Usado pelo worker (ADR-009) e pelo fluxo principal,
 * que resolve as pendentes mais antigas da mesma referência antes da operação nova (plano do G8, D12).
 */
export async function settleLockedPending(
  repos: Repositories,
  tx: WagerTransaction,
  wallet: Wallet,
  deps: PendingSettlerDeps,
): Promise<void> {
  const refExt = tx.referenceExternalTransactionId;
  const reference = refExt === undefined ? undefined : await repos.transactions.findByExternal(tx.providerId, refExt);
  const facts = await referenceFacts(repos, tx, reference);
  const expectedVersion = wallet.version;
  const outcome = settleWager({
    tx,
    wallet,
    reference: reference ?? null,
    referenceAlreadyReversed: facts.alreadyReversed,
    referenceAlreadySettled: facts.alreadySettled,
    now: deps.clock.now(),
    ids: deps.ids,
    retryPolicy: deps.retryPolicy,
    correlationId: `pending-worker:${tx.id}`,
    causationId: tx.id,
  });
  // UPDATE (não INSERT) e depois ledger/wallet/outbox, como no passo 5 do fluxo principal
  await repos.transactions.updatePending(tx);
  if (outcome.ledgerEntry) {
    await repos.ledger.insert(outcome.ledgerEntry);
    await repos.wallets.updateBalance(wallet, expectedVersion);
  }
  await repos.outbox.insertMany(outcome.events.map((event) => OutboxMessage.enqueue(event)));
}
