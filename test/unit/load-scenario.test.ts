import { describe, expect, test } from 'bun:test';
import { AMOUNTS, type LoadKind, type LoadWallet, MIX, createRng, pickKind, planOperation, recordOutcome } from '../load/scenario';

const emptyWallet = (): LoadWallet => ({ walletId: 'w', playerId: 'p', rounds: [], refundable: [] });

describe('createRng', () => {
  test('mesma semente → mesma sequência; sementes diferentes → sequências diferentes', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const seqA = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, b)).toEqual(seqA);
    expect(Array.from({ length: 5 }, c)).not.toEqual(seqA);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
  });
});

describe('pickKind (mix de design/04)', () => {
  test('10 000 sorteios ficam a ±2 p.p. do mix', () => {
    const rng = createRng(20261128);
    const counts: Record<LoadKind, number> = { BET: 0, WIN: 0, LOSS: 0, REFUND: 0 };
    for (let i = 0; i < 10_000; i++) counts[pickKind(rng)] += 1;
    for (const [kind, weight] of MIX) expect(Math.abs(counts[kind] / 100 - weight)).toBeLessThanOrEqual(2);
  });
});

describe('planOperation', () => {
  test('wallet sem rodada: WIN/LOSS/REFUND viram BET numa rodada nova', () => {
    const rng = createRng(1);
    let seq = 0;
    for (let i = 0; i < 200; i++) {
      const op = planOperation(emptyWallet(), rng, () => `r-${seq++}`);
      expect(op.kind).toBe('BET');
      expect(op.referenceExternalTransactionId).toBeUndefined();
    }
  });

  test('REFUND usa uma BET aplicada (mesma rodada e valor) e nunca a mesma duas vezes', () => {
    const rng = createRng(7);
    const wallet = emptyWallet();
    let seq = 0;
    for (let i = 0; i < 20; i++) {
      const op = planOperation(wallet, () => 0, () => `r-${seq++}`); // roll 0 → BET
      recordOutcome(wallet, op, `ext-${i}`, true);
    }
    const refunded = new Set<string>();
    for (let i = 0; i < 2_000 && wallet.refundable.length > 0; i++) {
      const op = planOperation(wallet, rng, () => `r-${seq++}`);
      if (op.kind !== 'REFUND') continue;
      const ref = op.reference;
      expect(ref).toBeDefined();
      if (ref === undefined) continue;
      expect(op.referenceExternalTransactionId).toBe(ref.externalTransactionId);
      expect(op.roundId).toBe(ref.roundId);
      expect(op.amount).toBe(ref.amount);
      expect(refunded.has(ref.externalTransactionId)).toBe(false);
      refunded.add(ref.externalTransactionId);
    }
    expect(refunded.size).toBeGreaterThan(0);
  });

  test('REFUND não aplicado devolve a BET; BET não aplicada não vira reembolsável', () => {
    const wallet = emptyWallet();
    const bet = planOperation(wallet, () => 0, () => 'r-1');
    recordOutcome(wallet, bet, 'ext-bet', false);
    expect(wallet.refundable).toHaveLength(0);
    expect(wallet.rounds).toEqual(['r-1']);
    recordOutcome(wallet, bet, 'ext-bet', true);
    const refund = planOperation(wallet, () => 0.99, () => 'r-x'); // roll alto → REFUND
    expect(refund.kind).toBe('REFUND');
    expect(wallet.refundable).toHaveLength(0);
    recordOutcome(wallet, refund, 'ext-refund', false);
    expect(wallet.refundable).toHaveLength(1);
  });

  test('todo valor gerado é uma das strings da lista (nenhuma conta com dinheiro)', () => {
    const rng = createRng(99);
    const wallet = emptyWallet();
    let seq = 0;
    for (let i = 0; i < 1_000; i++) {
      const op = planOperation(wallet, rng, () => `r-${seq++}`);
      expect(AMOUNTS).toContain(op.amount);
      recordOutcome(wallet, op, `ext-${i}`, true);
    }
  });
});
