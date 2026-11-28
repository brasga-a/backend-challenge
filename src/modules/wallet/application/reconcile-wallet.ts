import type { ReconciliationSnapshot } from '../../../application/ports';
import { Money } from '../../../shared/money';

export type ReconciliationReason = 'AGGREGATE_OUT_OF_RANGE';

/** Resposta do README §9 + `chainConsistent` (spec/03) + `reason` (plano do G6, D13 e D14). */
export interface ReconciliationReport {
  walletId: string;
  storedBalance: Money;
  /** `null` quando o agregado não cabe em numeric(20,2) (D14). */
  calculatedBalance: Money | null;
  /** `storedBalance − calculatedBalance` (D13): positivo = saldo gravado acima do ledger. */
  difference: Money | null;
  consistent: boolean;
  chainConsistent: boolean;
  checkedEntries: number;
  reason?: ReconciliationReason;
}

/**
 * Avaliação pura do retrato (D13): `consistent = difference == 0 ∧ chainConsistent`. A cadeia exige
 * 1º `balance_before` = 0, cada `balance_before` = `balance_after` anterior, versões contíguas começando em 1
 * (OPENING) ou 2 (wallet aberta com 0, R15) e última versão = `wallet.version`; sem lançamentos, `version` = 1.
 */
export function evaluateReconciliation(s: ReconciliationSnapshot): ReconciliationReport {
  const stored = Money.fromStored(s.storedAmount, s.currency);
  const chainConsistent = isChainConsistent(s);
  const base = { walletId: s.walletId, storedBalance: stored, chainConsistent, checkedEntries: s.entryCount };
  if (!s.aggregateInRange) {
    return { ...base, calculatedBalance: null, difference: null, consistent: false, reason: 'AGGREGATE_OUT_OF_RANGE' };
  }
  const calculated = Money.fromStored(s.calculatedAmount, s.currency);
  const difference = stored.subtract(calculated);
  return { ...base, calculatedBalance: calculated, difference, consistent: difference.isZero() && chainConsistent };
}

function isChainConsistent(s: ReconciliationSnapshot): boolean {
  if (s.entryCount === 0) return s.walletVersion === 1;
  const expectedFirst = s.firstKind === 'OPENING' ? 1 : 2;
  const firstBefore = s.firstBalanceBefore === null ? undefined : Money.fromStored(s.firstBalanceBefore, s.currency);
  return (
    s.firstVersion === expectedFirst &&
    firstBefore !== undefined &&
    firstBefore.isZero() &&
    s.chainBreaks === 0 &&
    s.versionGaps === 0 &&
    s.lastVersion === s.walletVersion
  );
}
