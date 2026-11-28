import { describe, expect, test } from 'bun:test';
import type { ReconciliationSnapshot } from '../../src/application/ports';
import { evaluateReconciliation } from '../../src/modules/wallet/application/reconcile-wallet';
import { ReconcileWalletUseCase } from '../../src/modules/wallet/application/reconcile-wallet.use-case';
import { NotFoundError } from '../../src/application/errors';

// design/01 § ReconcileWalletUseCase; README §9; plano do G6, D13 e D14
const snap = (o: Partial<ReconciliationSnapshot> = {}): ReconciliationSnapshot => ({
  walletId: 'w-1',
  currency: 'BRL',
  storedAmount: '75.00',
  walletVersion: 2,
  calculatedAmount: '75.00',
  aggregateInRange: true,
  entryCount: 2,
  firstVersion: 1,
  firstKind: 'OPENING',
  firstBalanceBefore: '0.00',
  lastVersion: 2,
  chainBreaks: 0,
  versionGaps: 0,
  ...o,
});

describe('evaluateReconciliation', () => {
  test('wallet com OPENING e uma BET → consistente, diferença 0.00', () => {
    const r = evaluateReconciliation(snap());
    expect(r.consistent).toBe(true);
    expect(r.chainConsistent).toBe(true);
    expect(r.difference?.toJSON()).toEqual({ amount: '0.00', currency: 'BRL' });
    expect(r.checkedEntries).toBe(2);
  });

  test('wallet vazia (aberta com 0, version 1, sem lançamentos) → consistente', () => {
    const r = evaluateReconciliation(
      snap({ storedAmount: '0.00', calculatedAmount: '0.00', walletVersion: 1, entryCount: 0, firstVersion: null, firstKind: null, firstBalanceBefore: null, lastVersion: null }),
    );
    expect(r.consistent).toBe(true);
    expect(r.checkedEntries).toBe(0);
  });

  test('aberta com 0 e 1º lançamento em v2 (R15) → consistente', () => {
    const r = evaluateReconciliation(snap({ firstVersion: 2, firstKind: 'WIN', walletVersion: 2, lastVersion: 2, entryCount: 1, storedAmount: '5.00', calculatedAmount: '5.00' }));
    expect(r.consistent).toBe(true);
  });

  test('sem lançamentos mas version ≠ 1 → cadeia inconsistente', () => {
    const r = evaluateReconciliation(snap({ storedAmount: '0.00', calculatedAmount: '0.00', walletVersion: 3, entryCount: 0, firstVersion: null, lastVersion: null }));
    expect(r.chainConsistent).toBe(false);
    expect(r.consistent).toBe(false);
  });

  test('saldo acima do ledger → difference positiva (stored − calculated)', () => {
    const r = evaluateReconciliation(snap({ storedAmount: '76.00' }));
    expect(r.consistent).toBe(false);
    expect(r.chainConsistent).toBe(true);
    expect(r.difference?.toJSON()).toEqual({ amount: '1.00', currency: 'BRL' });
  });

  test('saldo abaixo do ledger → difference negativa', () => {
    const r = evaluateReconciliation(snap({ storedAmount: '70.00' }));
    expect(r.difference?.toJSON()).toEqual({ amount: '-5.00', currency: 'BRL' });
  });

  test('soma certa e cadeia quebrada → consistent:false, chainConsistent:false', () => {
    const r = evaluateReconciliation(snap({ chainBreaks: 1 }));
    expect(r.difference?.isZero()).toBe(true);
    expect(r.consistent).toBe(false);
    expect(r.chainConsistent).toBe(false);
  });

  test('buraco de versão, 1º before ≠ 0, versão final ≠ wallet.version → cadeia inconsistente', () => {
    expect(evaluateReconciliation(snap({ versionGaps: 1 })).chainConsistent).toBe(false);
    expect(evaluateReconciliation(snap({ firstBalanceBefore: '10.00' })).chainConsistent).toBe(false);
    expect(evaluateReconciliation(snap({ lastVersion: 1 })).chainConsistent).toBe(false);
    expect(evaluateReconciliation(snap({ firstVersion: 2, firstKind: 'OPENING' })).chainConsistent).toBe(false);
  });

  test('agregado fora de numeric(20,2) → calculated/difference null e reason (D14)', () => {
    const r = evaluateReconciliation(snap({ aggregateInRange: false, calculatedAmount: '0.00' }));
    expect(r.consistent).toBe(false);
    expect(r.calculatedBalance).toBeNull();
    expect(r.difference).toBeNull();
    expect(r.reason).toBe('AGGREGATE_OUT_OF_RANGE');
  });
});

describe('ReconcileWalletUseCase', () => {
  test('divergência chama mismatch; consistente não; nunca escreve (o reader só lê)', async () => {
    const mismatches: string[] = [];
    const reader = { snapshot: async (id: string) => (id === 'bad' ? snap({ walletId: 'bad', storedAmount: '1.00' }) : snap()) };
    const uc = new ReconcileWalletUseCase(reader, { mismatch: (r) => mismatches.push(r.walletId) });
    expect((await uc.execute('ok')).consistent).toBe(true);
    expect((await uc.execute('bad')).consistent).toBe(false);
    expect(mismatches).toEqual(['bad']);
  });

  test('wallet inexistente → NotFoundError', async () => {
    const uc = new ReconcileWalletUseCase({ snapshot: async () => undefined });
    await expect(uc.execute('x')).rejects.toBeInstanceOf(NotFoundError);
  });
});
