import { describe, expect, test } from 'bun:test';
import { LedgerDirection } from '../../src/modules/wallet/domain/ledger-entry';
import { FailureCode as F } from '../../src/modules/wagering/domain/failure-code';
import {
  type WagerTransaction,
  WagerTransactionKind as K,
  WagerTransactionStatus as S,
} from '../../src/modules/wagering/domain/wager-transaction';
import { brl, makeTx, openWallet, settle, T0, type TxOverrides } from '../support/domain-fixtures';

/** BET já processada para servir de referência. */
function processedBet(amount = '25.00', ext = 'bet-1'): WagerTransaction {
  const w = openWallet('1000.00');
  const bet = makeTx({ kind: K.Bet, amount, externalTransactionId: ext });
  settle(bet, w);
  expect(bet.status).toBe(S.Processed);
  return bet;
}

/** Referência já PROCESSED construída direto, para variar o contexto sem passar pela política. */
function processedRef(o: TxOverrides): WagerTransaction {
  const ref = makeTx(o);
  ref.markProcessed(undefined, T0, brl('0.00'));
  return ref;
}

function eventTypes(o: { events: Array<{ eventType: string }> }): string[] {
  return o.events.map((e) => e.eventType);
}

describe('BET', () => {
  test('debita, 1 lançamento DEBIT, eventos Processed + BalanceChanged', () => {
    const w = openWallet('1000.00');
    const tx = makeTx({ kind: K.Bet, amount: '25.00' });
    const o = settle(tx, w);
    expect(tx.status).toBe(S.Processed);
    expect(w.balance.toString()).toBe('975.00');
    expect(tx.resultBalance?.toString()).toBe('975.00');
    expect(o.ledgerEntry?.direction).toBe(LedgerDirection.Debit);
    expect(eventTypes(o)).toEqual(['WagerTransactionProcessed', 'WalletBalanceChanged']);
  });

  test('saldo insuficiente → REJECTED INSUFFICIENT_FUNDS, sem lançamento, saldo intacto', () => {
    const w = openWallet('10.00');
    const tx = makeTx({ kind: K.Bet, amount: '10.01' });
    const o = settle(tx, w);
    expect(tx.status).toBe(S.Rejected);
    expect(tx.failureCode).toBe(F.InsufficientFunds);
    expect(o.ledgerEntry).toBeUndefined();
    expect(w.balance.toString()).toBe('10.00');
    expect(w.version).toBe(1);
    expect(eventTypes(o)).toEqual(['WagerTransactionRejected']);
  });

  test('cenário obrigatório (sequencial no domínio): 100.00, duas BETs de 80.00', () => {
    const w = openWallet('100.00');
    const a = makeTx({ kind: K.Bet, amount: '80.00' });
    const b = makeTx({ kind: K.Bet, amount: '80.00' });
    const oa = settle(a, w);
    const ob = settle(b, w);
    expect([a.status, b.status]).toEqual([S.Processed, S.Rejected]);
    expect(b.failureCode).toBe(F.InsufficientFunds);
    expect(w.balance.toString()).toBe('20.00');
    expect([oa.ledgerEntry, ob.ledgerEntry].filter(Boolean)).toHaveLength(1);
  });

  test('moeda diferente da wallet → CURRENCY_MISMATCH', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ currency: 'USD' });
    settle(tx, w);
    expect(tx.failureCode).toBe(F.CurrencyMismatch);
    expect(w.balance.toString()).toBe('100.00');
  });

  test('rejeição guarda o saldo observado na moeda da wallet, não na da operação (INV-I03)', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ currency: 'USD' });
    settle(tx, w);
    expect(tx.resultBalance?.equals(brl('100.00'))).toBe(true);
  });

  test('wallet da aposta diferente da wallet carregada → PLAYER_WALLET_MISMATCH', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ walletId: 'outra-wallet' });
    settle(tx, w);
    expect(tx.failureCode).toBe(F.PlayerWalletMismatch);
    expect(w.balance.toString()).toBe('100.00');
  });

  test('player diferente do dono da wallet → PLAYER_WALLET_MISMATCH', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ playerId: 'outro-player' });
    settle(tx, w);
    expect(tx.failureCode).toBe(F.PlayerWalletMismatch);
  });
});

describe('WIN', () => {
  test('credita', () => {
    const w = openWallet('10.00');
    const tx = makeTx({ kind: K.Win, amount: '50.00' });
    const o = settle(tx, w);
    expect(w.balance.toString()).toBe('60.00');
    expect(o.ledgerEntry?.direction).toBe(LedgerDirection.Credit);
  });

  test('pode referenciar a BET da mesma rodada', () => {
    const bet = processedBet();
    const w = openWallet('0.00');
    const tx = makeTx({ kind: K.Win, ref: 'bet-1', amount: '100.00' });
    settle(tx, w, { reference: bet });
    expect(tx.status).toBe(S.Processed);
    expect(tx.referenceTransactionId).toBe(bet.id);
  });

  test('referência de outra rodada → REFERENCE_MISMATCH', () => {
    const bet = processedBet();
    const tx = makeTx({ kind: K.Win, ref: 'bet-1', roundId: 'outra' });
    settle(tx, openWallet('0.00'), { reference: bet });
    expect(tx.failureCode).toBe(F.ReferenceMismatch);
  });

  test('referência ainda não chegou → PENDING_REFERENCE', () => {
    const tx = makeTx({ kind: K.Win, ref: 'bet-futura' });
    const o = settle(tx, openWallet('0.00'), { reference: null });
    expect(tx.status).toBe(S.PendingReference);
    expect(eventTypes(o)).toEqual(['WagerTransactionPendingReference']);
  });
});

describe('LOSS', () => {
  test('PROCESSED sem mover saldo, sem lançamento, sem WalletBalanceChanged', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ kind: K.Loss, amount: '25.00' });
    const o = settle(tx, w);
    expect(tx.status).toBe(S.Processed);
    expect(o.ledgerEntry).toBeUndefined();
    expect(w.balance.toString()).toBe('100.00');
    expect(w.version).toBe(1);
    expect(eventTypes(o)).toEqual(['WagerTransactionProcessed']);
  });
});

describe('REFUND', () => {
  test('reverte BET PROCESSED com crédito do mesmo valor', () => {
    const bet = processedBet('25.00');
    const w = openWallet('975.00');
    const tx = makeTx({ kind: K.Refund, ref: 'bet-1', amount: '25.00' });
    const o = settle(tx, w, { reference: bet });
    expect(tx.status).toBe(S.Processed);
    expect(w.balance.toString()).toBe('1000.00');
    expect(o.ledgerEntry?.direction).toBe(LedgerDirection.Credit);
    expect(tx.referenceTransactionId).toBe(bet.id);
  });

  test('só referencia BET', () => {
    const w = openWallet('0.00');
    const win = makeTx({ kind: K.Win, externalTransactionId: 'win-1' });
    settle(win, w);
    const tx = makeTx({ kind: K.Refund, ref: 'win-1' });
    settle(tx, w, { reference: win });
    expect(tx.failureCode).toBe(F.ReferenceKindNotAllowed);
  });

  test('valor diferente → AMOUNT_MISMATCH (reversão parcial fora de escopo)', () => {
    const bet = processedBet('25.00');
    const tx = makeTx({ kind: K.Refund, ref: 'bet-1', amount: '10.00' });
    settle(tx, openWallet('0.00'), { reference: bet });
    expect(tx.failureCode).toBe(F.AmountMismatch);
  });

  test('uma única vez → ALREADY_REVERSED', () => {
    const bet = processedBet();
    const tx = makeTx({ kind: K.Refund, ref: 'bet-1' });
    settle(tx, openWallet('0.00'), { reference: bet, alreadyReversed: true });
    expect(tx.failureCode).toBe(F.AlreadyReversed);
  });

  test('referência REJECTED → REFERENCE_NOT_PROCESSED', () => {
    const bet = makeTx({ kind: K.Bet, externalTransactionId: 'bet-x', amount: '999.00' });
    settle(bet, openWallet('1.00'));
    expect(bet.status).toBe(S.Rejected);
    const tx = makeTx({ kind: K.Refund, ref: 'bet-x', amount: '999.00' });
    settle(tx, openWallet('1.00'), { reference: bet });
    expect(tx.failureCode).toBe(F.ReferenceNotProcessed);
  });

  test('referência em PENDING_REFERENCE → dependente também espera', () => {
    const rb = makeTx({ kind: K.Win, externalTransactionId: 'w1', ref: 'nao-existe' });
    settle(rb, openWallet('0.00'));
    expect(rb.status).toBe(S.PendingReference);
    const tx = makeTx({ kind: K.Rollback, ref: 'w1' });
    settle(tx, openWallet('100.00'), { reference: rb });
    expect(tx.status).toBe(S.PendingReference);
  });

  test.each([
    ['provider', { providerId: 'provider-b' }],
    ['player', { playerId: 'outro' }],
    ['wallet', { walletId: 'outra-wallet' }],
    ['moeda', { currency: 'USD' }],
    ['rodada', { roundId: 'outra' }],
  ])('referência de outro(a) %s → REFERENCE_MISMATCH (INV-F10)', (_l, change) => {
    // varia a referência, não a transação: assim a regra de player/wallet da aposta não mascara o teste
    const ref = processedRef({ kind: K.Bet, externalTransactionId: 'bet-1', ...change });
    const tx = makeTx({ kind: K.Refund, ref: 'bet-1' });
    settle(tx, openWallet('0.00'), { reference: ref });
    expect(tx.failureCode).toBe(F.ReferenceMismatch);
  });

  test('referência em PENDING (em voo) → aguarda, não rejeita', () => {
    const ref = makeTx({ kind: K.Bet, externalTransactionId: 'bet-voo' });
    expect(ref.status).toBe(S.Pending);
    const tx = makeTx({ kind: K.Refund, ref: 'bet-voo' });
    settle(tx, openWallet('0.00'), { reference: ref });
    expect(tx.status).toBe(S.PendingReference);
  });
});

describe('ROLLBACK', () => {
  test('de BET → crédito', () => {
    const bet = processedBet('25.00');
    const w = openWallet('975.00');
    const tx = makeTx({ kind: K.Rollback, ref: 'bet-1' });
    const o = settle(tx, w, { reference: bet });
    expect(o.ledgerEntry?.direction).toBe(LedgerDirection.Credit);
    expect(w.balance.toString()).toBe('1000.00');
  });

  test('de WIN → débito', () => {
    const w = openWallet('0.00');
    const win = makeTx({ kind: K.Win, externalTransactionId: 'win-1', amount: '40.00' });
    settle(win, w);
    const tx = makeTx({ kind: K.Rollback, ref: 'win-1', amount: '40.00' });
    const o = settle(tx, w, { reference: win });
    expect(o.ledgerEntry?.direction).toBe(LedgerDirection.Debit);
    expect(w.balance.toString()).toBe('0.00');
  });

  test('de REFUND → débito', () => {
    const bet = processedBet('25.00');
    const w = openWallet('975.00');
    const refund = makeTx({ kind: K.Refund, externalTransactionId: 'ref-1', ref: 'bet-1' });
    settle(refund, w, { reference: bet });
    const tx = makeTx({ kind: K.Rollback, ref: 'ref-1' });
    settle(tx, w, { reference: refund });
    expect(tx.status).toBe(S.Processed);
    expect(w.balance.toString()).toBe('975.00');
  });

  test('não referencia LOSS nem ROLLBACK', () => {
    const w = openWallet('100.00');
    const loss = makeTx({ kind: K.Loss, externalTransactionId: 'l1' });
    settle(loss, w);
    const tx = makeTx({ kind: K.Rollback, ref: 'l1' });
    settle(tx, w, { reference: loss });
    expect(tx.failureCode).toBe(F.ReferenceKindNotAllowed);
  });

  test('reversão que negativaria → REVERSAL_INSUFFICIENT_FUNDS (≠ INSUFFICIENT_FUNDS), auditável', () => {
    const w = openWallet('0.00');
    const win = makeTx({ kind: K.Win, externalTransactionId: 'win-1', amount: '40.00' });
    settle(win, w);
    w.debit(brl('30.00'), { transactionId: 'bet-z', ledgerEntryId: 'e-z', at: T0 }); // jogador gastou
    const tx = makeTx({ kind: K.Rollback, ref: 'win-1', amount: '40.00' });
    const o = settle(tx, w, { reference: win });
    expect(tx.status).toBe(S.Rejected);
    expect(tx.failureCode).toBe(F.ReversalInsufficientFunds);
    expect(tx.failureCode).not.toBe(F.InsufficientFunds);
    expect(o.ledgerEntry).toBeUndefined();
    expect(w.balance.toString()).toBe('10.00');
    expect(eventTypes(o)).toEqual(['WagerTransactionRejected']);
  });

  test('BET já revertida por REFUND não aceita ROLLBACK (ADR-007)', () => {
    const bet = processedBet();
    const tx = makeTx({ kind: K.Rollback, ref: 'bet-1' });
    settle(tx, openWallet('0.00'), { reference: bet, alreadyReversed: true });
    expect(tx.failureCode).toBe(F.AlreadyReversed);
  });
});

describe('Referências fora de ordem (worker)', () => {
  test('REFUND antes da BET: espera, BET chega, aplica', () => {
    const w = openWallet('100.00');
    const refund = makeTx({ kind: K.Refund, ref: 'bet-late', amount: '25.00' });
    settle(refund, w, { reference: null });
    expect(refund.status).toBe(S.PendingReference);
    expect(w.balance.toString()).toBe('100.00');

    const bet = makeTx({ kind: K.Bet, externalTransactionId: 'bet-late', amount: '25.00' });
    settle(bet, w);
    expect(w.balance.toString()).toBe('75.00');

    const o = settle(refund, w, { reference: bet, now: new Date(T0.getTime() + 50) });
    expect(refund.status).toBe(S.Processed);
    expect(w.balance.toString()).toBe('100.00');
    expect(eventTypes(o)).toEqual(['WagerTransactionProcessed', 'WalletBalanceChanged']);
  });

  test('referência ainda ausente: agenda retry sem novo evento', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ kind: K.Refund, ref: 'never' });
    settle(tx, w);
    const o = settle(tx, w, { reference: null, now: new Date(T0.getTime() + 20) });
    expect(tx.status).toBe(S.PendingReference);
    expect(tx.attempts).toBe(1);
    expect(o.events).toHaveLength(0);
  });

  test('esgotou tentativas → REJECTED REFERENCE_NOT_FOUND + evento', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ kind: K.Refund, ref: 'never' });
    settle(tx, w); // PENDING_REFERENCE, attempts 0
    settle(tx, w); // attempts 1
    settle(tx, w); // attempts 2
    const o = settle(tx, w); // 3ª reavaliação atinge maxAttempts=3
    expect(tx.status).toBe(S.Rejected);
    expect(tx.failureCode).toBe(F.ReferenceNotFound);
    expect(eventTypes(o)).toEqual(['WagerTransactionRejected']);
  });

  test('esgotou tentativas → rejeição guarda o saldo observado (replay, INV-I03)', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ kind: K.Refund, ref: 'never' });
    for (let i = 0; i < 4; i += 1) settle(tx, w);
    expect(tx.status).toBe(S.Rejected);
    expect(tx.resultBalance?.equals(brl('100.00'))).toBe(true);
  });

  test('TTL expirado → REJECTED mesmo com poucas tentativas', () => {
    const w = openWallet('100.00');
    const tx = makeTx({ kind: K.Refund, ref: 'never' });
    settle(tx, w);
    settle(tx, w, { now: new Date(T0.getTime() + 60_000) });
    expect(tx.failureCode).toBe(F.ReferenceNotFound);
  });
});

describe('Settlement — consistência saldo/ledger', () => {
  test('sequência mista: saldo final == inicial + Σ lançamentos', () => {
    const w = openWallet('500.00');
    const entries = [];
    const bet = makeTx({ kind: K.Bet, externalTransactionId: 'b1', amount: '100.00' });
    entries.push(settle(bet, w).ledgerEntry);
    entries.push(settle(makeTx({ kind: K.Win, amount: '250.00', externalTransactionId: 'w1' }), w).ledgerEntry);
    entries.push(settle(makeTx({ kind: K.Loss, amount: '0.00' }), w).ledgerEntry);
    entries.push(settle(makeTx({ kind: K.Bet, amount: '9999.00' }), w).ledgerEntry);
    entries.push(settle(makeTx({ kind: K.Refund, ref: 'b1', amount: '100.00' }), w, { reference: bet }).ledgerEntry);
    const applied = entries.filter((e) => e !== undefined);
    const reconstructed = applied.reduce(
      (acc, e) => (e.direction === LedgerDirection.Credit ? acc.add(e.money) : acc.subtract(e.money)),
      brl('500.00'),
    );
    expect(reconstructed.equals(w.balance)).toBe(true);
    expect(w.version).toBe(1 + applied.length);
    applied.forEach((e, i) => expect(e.walletVersion).toBe(2 + i));
  });

  test('não liquida transação terminal e não altera a wallet (INV-S01)', () => {
    const w = openWallet('100.00');
    const tx = makeTx();
    settle(tx, w);
    const before = { balance: w.balance.toString(), version: w.version, updatedAt: w.updatedAt.getTime() };
    expect(() => settle(tx, w)).toThrow(/terminal/);
    expect({ balance: w.balance.toString(), version: w.version, updatedAt: w.updatedAt.getTime() }).toEqual(before);
  });

  test('OPENING não passa pela política', () => {
    // garantido por construção: WagerTransaction.create rejeita OPENING
    expect(() => makeTx({ kind: K.Opening })).toThrow();
  });
});

describe('Matriz de kinds referenciáveis (README §7 regra 3)', () => {
  // Oráculo escrito à mão, independente de ALLOWED_REFERENCE_KINDS.
  const allowed: Record<string, readonly K[]> = {
    [K.Win]: [K.Bet],
    [K.Loss]: [K.Bet],
    [K.Refund]: [K.Bet],
    [K.Rollback]: [K.Bet, K.Win, K.Refund],
  };
  const referenced = [K.Bet, K.Win, K.Loss, K.Refund, K.Rollback];
  for (const kind of [K.Win, K.Loss, K.Refund, K.Rollback]) {
    for (const refKind of referenced) {
      const ok = allowed[kind]?.includes(refKind) ?? false;
      test(`${kind} referenciando ${refKind} → ${ok ? 'PROCESSED' : 'REFERENCE_KIND_NOT_ALLOWED'}`, () => {
        const needsRef = refKind === K.Refund || refKind === K.Rollback;
        const ref = processedRef({ kind: refKind, externalTransactionId: 'ref-1', ...(needsRef ? { ref: 'x' } : {}) });
        const tx = makeTx({ kind, ref: 'ref-1' });
        settle(tx, openWallet('1000.00'), { reference: ref });
        if (ok) {
          expect(tx.status).toBe(S.Processed);
        } else {
          expect(tx.failureCode).toBe(F.ReferenceKindNotAllowed);
        }
      });
    }
  }
});

describe('teto do saldo (G8, D3; revisão A B1)', () => {
  test('WIN que passaria de numeric(20,2) → REJECTED BALANCE_LIMIT_EXCEEDED, saldo intacto', () => {
    const w = openWallet('0.00');
    const max = '9999999999999999.99';
    for (let i = 0; i < 100; i++) {
      const win = makeTx({ kind: K.Win, amount: max, externalTransactionId: `win-${i}` });
      settle(win, w);
      expect(win.status).toBe(S.Processed);
    }
    expect(w.balance.toString()).toBe('999999999999999999.00');
    const ok = makeTx({ kind: K.Win, amount: '0.99', externalTransactionId: 'win-ok' });
    settle(ok, w);
    expect(ok.status).toBe(S.Processed);
    expect(w.balance.toString()).toBe('999999999999999999.99');
    const over = makeTx({ kind: K.Win, amount: '0.01', externalTransactionId: 'win-over' });
    const o = settle(over, w);
    expect(over.status).toBe(S.Rejected);
    expect(over.failureCode).toBe(F.BalanceLimitExceeded);
    expect(o.ledgerEntry).toBeUndefined();
    expect(w.balance.toString()).toBe('999999999999999999.99');
  });
});

describe('um resultado por BET (ADR-014; decisão do arquiteto no G8)', () => {
  test('WIN de BET já liquidada (WIN ou LOSS) → REJECTED REFERENCE_ALREADY_SETTLED, sem lançamento', () => {
    const bet = processedBet();
    for (const kind of [K.Win, K.Loss]) {
      const w = openWallet('1000.00');
      const tx = makeTx({ kind, ref: 'bet-1', amount: kind === K.Win ? '50.00' : '0.00' });
      const o = settle(tx, w, { reference: bet, alreadySettled: true });
      expect(tx.status).toBe(S.Rejected);
      expect(tx.failureCode).toBe(F.ReferenceAlreadySettled);
      expect(o.ledgerEntry).toBeUndefined();
      expect(w.balance.toString()).toBe('1000.00');
      expect(eventTypes(o)).toEqual(['WagerTransactionRejected']);
    }
  });

  test('WIN/LOSS de BET já revertida (REFUND/ROLLBACK) → REJECTED ALREADY_REVERSED', () => {
    const bet = processedBet();
    for (const kind of [K.Win, K.Loss]) {
      const w = openWallet('1000.00');
      const tx = makeTx({ kind, ref: 'bet-1', amount: kind === K.Win ? '50.00' : '0.00' });
      settle(tx, w, { reference: bet, alreadyReversed: true });
      expect(tx.status).toBe(S.Rejected);
      expect(tx.failureCode).toBe(F.AlreadyReversed);
      expect(w.balance.toString()).toBe('1000.00');
    }
  });

  test('o 1º resultado segue aceito; WIN sem referência não é afetado', () => {
    const bet = processedBet();
    const w = openWallet('1000.00');
    const first = makeTx({ kind: K.Win, ref: 'bet-1', amount: '50.00' });
    settle(first, w, { reference: bet });
    expect(first.status).toBe(S.Processed);
    const free = makeTx({ kind: K.Win, amount: '5.00', externalTransactionId: 'win-free' });
    settle(free, w, { alreadySettled: true });
    expect(free.status).toBe(S.Processed);
  });
});

describe('BET com resultado não volta (ADR-007 R1; decisão do arquiteto no G8)', () => {
  test('REFUND/ROLLBACK de BET com resultado ativo → REJECTED REFERENCE_ALREADY_SETTLED, sem lançamento', () => {
    const bet = processedBet();
    for (const kind of [K.Refund, K.Rollback]) {
      const w = openWallet('1000.00');
      const tx = makeTx({ kind, ref: 'bet-1', amount: '25.00', externalTransactionId: `rev-${kind}` });
      const o = settle(tx, w, { reference: bet, alreadySettled: true });
      expect(tx.status).toBe(S.Rejected);
      expect(tx.failureCode).toBe(F.ReferenceAlreadySettled);
      expect(o.ledgerEntry).toBeUndefined();
      expect(w.balance.toString()).toBe('1000.00');
    }
  });

  test('sem resultado ativo (nunca houve, ou o WIN foi desfeito por ROLLBACK) → REFUND aceito', () => {
    const bet = processedBet();
    const w = openWallet('1000.00');
    const refund = makeTx({ kind: K.Refund, ref: 'bet-1', amount: '25.00', externalTransactionId: 'refund-1' });
    settle(refund, w, { reference: bet, alreadySettled: false });
    expect(refund.status).toBe(S.Processed);
  });

  test('já revertida tem prioridade sobre já liquidada', () => {
    const bet = processedBet();
    const w = openWallet('1000.00');
    const tx = makeTx({ kind: K.Refund, ref: 'bet-1', amount: '25.00', externalTransactionId: 'refund-2' });
    settle(tx, w, { reference: bet, alreadyReversed: true, alreadySettled: true });
    expect(tx.failureCode).toBe(F.AlreadyReversed);
  });
});

describe('dono da wallet (ADR-006; decisão do arquiteto no G8)', () => {
  test('o 1º provider vira dono; o mesmo segue dono; outro é estrangeiro', () => {
    const w = openWallet('10.00');
    expect(w.ownerProviderId).toBeUndefined();
    expect(w.claimFor('provider-a')).toBe('CLAIMED');
    expect(w.ownerProviderId).toBe('provider-a');
    expect(w.claimFor('provider-a')).toBe('OWNER');
    expect(w.claimFor('provider-b')).toBe('FOREIGN');
    expect(w.ownerProviderId).toBe('provider-a');
    expect(w.version).toBe(1); // dono não é mudança de saldo (INV-F14)
  });
});
