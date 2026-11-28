import { errorCodeOf } from '../../../application/errors';
import { type MonotonicClock, PERFORMANCE_CLOCK } from '../../../application/ports';
import type { ProcessWagerCommand, ProcessWagerTransactionUseCase } from './process-wager-transaction.use-case';
import type { WagerResult } from './wager-result';

/** Borda que chamou o use case (label `source` de design/03; `worker` é o ResolvePendingReferenceUseCase). */
export type WagerSource = 'http' | 'sqs';

export interface WagerDecision {
  source: WagerSource;
  result: WagerResult;
  seconds: number;
}

export interface WagerFailure {
  source: WagerSource;
  /** `code` da ADR-010 (D8). */
  code: string;
  error: unknown;
  seconds: number;
}

/** Observação da borda (log e métrica); sem prom-client nem logger aqui (plano do G6, D7). */
export interface WagerOutcomeObserver {
  decided?(decision: WagerDecision): void;
  failed?(failure: WagerFailure): void;
}

/**
 * Decorador do ProcessWagerTransactionUseCase usado pelo controller e pelo consumer: mede a duração e avisa o
 * observer do resultado (ou do erro, que continua subindo sem mudança).
 */
export class InstrumentedWagerProcessor {
  constructor(
    private readonly useCase: ProcessWagerTransactionUseCase,
    private readonly observer: WagerOutcomeObserver = {},
    private readonly clock: MonotonicClock = PERFORMANCE_CLOCK,
  ) {}

  async execute(cmd: ProcessWagerCommand, source: WagerSource): Promise<WagerResult> {
    const start = this.clock.nowSeconds();
    try {
      const result = await this.useCase.execute(cmd);
      this.observer.decided?.({ source, result, seconds: this.clock.nowSeconds() - start });
      return result;
    } catch (error) {
      this.observer.failed?.({ source, code: errorCodeOf(error), error, seconds: this.clock.nowSeconds() - start });
      throw error;
    }
  }
}
