import { NotFoundError } from '../../../application/errors';
import type { ReconciliationReader } from '../../../application/ports';
import { evaluateReconciliation, type ReconciliationReport } from './reconcile-wallet';

export interface ReconciliationObserver {
  /** Divergência: log `error` + `reconciliation_mismatch_total` (README §9). */
  mismatch?(report: ReconciliationReport): void;
  checked?(report: ReconciliationReport): void;
}

/**
 * ReconcileWalletUseCase (design/01; README §9): lê o retrato num snapshot só de leitura e compara o saldo
 * materializado com o ledger. **Nunca corrige**: divergência é logada, contada e sinalizada na resposta.
 */
export class ReconcileWalletUseCase {
  constructor(
    private readonly reader: ReconciliationReader,
    private readonly observer: ReconciliationObserver = {},
  ) {}

  async execute(walletId: string): Promise<ReconciliationReport> {
    const snapshot = await this.reader.snapshot(walletId);
    if (snapshot === undefined) throw new NotFoundError(`wallet ${walletId} não encontrada`);
    const report = evaluateReconciliation(snapshot);
    this.observer.checked?.(report);
    if (!report.consistent) this.observer.mismatch?.(report);
    return report;
  }
}
