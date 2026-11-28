import { describe, expect, test } from 'bun:test';
import { IdempotencyConflictError, LockTimeoutError, WalletNotFoundError } from '../../src/application/errors';
import type { MonotonicClock } from '../../src/application/ports';
import {
  InstrumentedWagerProcessor,
  type WagerDecision,
  type WagerFailure,
} from '../../src/modules/wagering/application/instrumented-wager-processor';
import type {
  ProcessWagerCommand,
  ProcessWagerTransactionUseCase,
} from '../../src/modules/wagering/application/process-wager-transaction.use-case';
import type { WagerResult } from '../../src/modules/wagering/application/wager-result';
import { WagerMetrics } from '../../src/modules/observability/metrics/wager-metrics';
import { wagerOutcomeObserver } from '../../src/modules/wagering/infrastructure/wager-observers';
import { metricValue, parseMetrics } from '../support/metrics';

// plano do G6, D5–D8: decorador da borda mede duração e classifica resultado/erro (use case falso)
const clock = (): MonotonicClock => {
  let t = 10;
  return { nowSeconds: () => (t += 0.25) };
};
const tx = { id: 'tx-1', walletId: 'w-1', providerId: 'provider-a', kind: 'BET', status: 'PROCESSED', failureCode: undefined };
const fakeUseCase = (outcome: () => Promise<WagerResult>) => ({ execute: outcome }) as unknown as ProcessWagerTransactionUseCase;
const cmd = {} as ProcessWagerCommand;
const result = (replay: boolean) => ({ transaction: tx, idempotentReplay: replay }) as unknown as WagerResult;

describe('InstrumentedWagerProcessor', () => {
  test('resultado: observer recebe a fonte, o resultado e a duração; o resultado sai igual', async () => {
    const decisions: WagerDecision[] = [];
    const p = new InstrumentedWagerProcessor(fakeUseCase(async () => result(false)), { decided: (d) => decisions.push(d) }, clock());
    const out = await p.execute(cmd, 'sqs');
    expect(out.idempotentReplay).toBe(false);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.source).toBe('sqs');
    expect(decisions[0]?.seconds).toBeCloseTo(0.25);
  });

  test('erro: observer recebe o code da ADR-010 e o erro continua subindo', async () => {
    for (const [error, code] of [
      [new IdempotencyConflictError('x'), 'IDEMPOTENCY_CONFLICT'],
      [new WalletNotFoundError('w'), 'WALLET_NOT_FOUND'],
      [new LockTimeoutError(), 'LOCK_TIMEOUT'],
      [new Error('desconhecido'), 'INTERNAL_INVARIANT_VIOLATION'],
    ] as const) {
      const failures: WagerFailure[] = [];
      const p = new InstrumentedWagerProcessor(fakeUseCase(async () => Promise.reject(error)), { failed: (f) => failures.push(f) }, clock());
      await expect(p.execute(cmd, 'http')).rejects.toBe(error);
      expect(failures[0]?.code).toBe(code);
    }
  });
});

describe('observer de métricas da borda', () => {
  test('decisão nova conta em wager_transactions_total; replay só em idempotent_replays_total (D5)', async () => {
    const metrics = new WagerMetrics();
    const p = new InstrumentedWagerProcessor(fakeUseCase(async () => result(false)), wagerOutcomeObserver(metrics), clock());
    const r = new InstrumentedWagerProcessor(fakeUseCase(async () => result(true)), wagerOutcomeObserver(metrics), clock());
    await p.execute(cmd, 'http');
    await r.execute(cmd, 'http');
    await r.execute(cmd, 'http');
    const s = parseMetrics(await metrics.render());
    expect(metricValue(s, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'http' })).toBe(1);
    expect(metricValue(s, 'idempotent_replays_total', { source: 'http' })).toBe(2);
    expect(metricValue(s, 'wager_processing_duration_seconds_count', { source: 'http', status: 'PROCESSED' })).toBe(3);
  });

  test('conflito e wallet inexistente contam por fonte; duração com o code (D8)', async () => {
    const metrics = new WagerMetrics();
    const conflict = new InstrumentedWagerProcessor(
      fakeUseCase(async () => Promise.reject(new IdempotencyConflictError('x'))),
      wagerOutcomeObserver(metrics),
      clock(),
    );
    const missing = new InstrumentedWagerProcessor(
      fakeUseCase(async () => Promise.reject(new WalletNotFoundError('w'))),
      wagerOutcomeObserver(metrics),
      clock(),
    );
    await conflict.execute(cmd, 'sqs').catch(() => undefined);
    await missing.execute(cmd, 'sqs').catch(() => undefined);
    const s = parseMetrics(await metrics.render());
    expect(metricValue(s, 'idempotency_conflicts_total', { source: 'sqs' })).toBe(1);
    expect(metricValue(s, 'wallet_not_found_total', { source: 'sqs' })).toBe(1);
    expect(metricValue(s, 'wager_processing_duration_seconds_count', { source: 'sqs', status: 'WALLET_NOT_FOUND' })).toBe(1);
    expect(metricValue(s, 'wager_transactions_total', { kind: 'BET', status: 'PROCESSED', source: 'sqs' })).toBe(0);
  });
});
