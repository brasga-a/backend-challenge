import { describe, expect, test } from 'bun:test';
import { histogramQuantile, outcomeOf, percentile, type Sample, summarizeLatency, summarizeRun } from '../load/stats';

describe('percentile (nearest-rank)', () => {
  test('uma amostra: todo percentil é ela', () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 99)).toBe(7);
  });
  test('duas amostras: p50 é a menor, p99 é a maior', () => {
    expect(percentile([1, 9], 50)).toBe(1);
    expect(percentile([1, 9], 99)).toBe(9);
  });
  test('1..100: p50 = 50, p95 = 95, p99 = 99', () => {
    const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(95);
    expect(percentile(sorted, 99)).toBe(99);
    expect(percentile(sorted, 100)).toBe(100);
  });
  test('vazio → 0', () => {
    expect(percentile([], 99)).toBe(0);
    expect(summarizeLatency([])).toEqual({ count: 0, p50: 0, p95: 0, p99: 0, max: 0 });
  });
  test('summarizeLatency ordena a entrada sem alterá-la', () => {
    const input = [30, 10, 20];
    expect(summarizeLatency(input)).toEqual({ count: 3, p50: 20, p95: 30, p99: 30, max: 30 });
    expect(input).toEqual([30, 10, 20]);
  });
});

describe('outcomeOf (D6)', () => {
  test('201 aplicada, 200 replay, 422 rejeitada, 202 pendente, 409 conflito; resto é erro', () => {
    expect([201, 200, 422, 202, 409, 503, 500, 0, 400].map(outcomeOf)).toEqual([
      'applied',
      'replay',
      'rejected',
      'pending',
      'conflict',
      'error',
      'error',
      'error',
      'error',
    ]);
  });
});

describe('summarizeRun', () => {
  const sample = (at: number, status: number, code?: string): Sample => ({ at, latencyMs: 10, status, code, kind: 'BET' });
  test('descarta o aquecimento e calcula ops/s na janela medida', () => {
    const samples = [sample(500, 201), sample(1500, 201), sample(2000, 422, 'INSUFFICIENT_FUNDS'), sample(2500, 503, 'LOCK_TIMEOUT')];
    const s = summarizeRun(samples, 1000, 3000);
    expect(s.total).toBe(3);
    expect(s.measuredSeconds).toBe(2);
    expect(s.throughput).toBe(1.5);
    expect(s.byOutcome).toEqual({ applied: 1, replay: 0, rejected: 1, pending: 0, conflict: 0, error: 1 });
    expect(s.byStatusCode).toEqual({ '201': 1, '422 INSUFFICIENT_FUNDS': 1, '503 LOCK_TIMEOUT': 1 });
    expect(s.errorRate).toBeCloseTo(1 / 3);
  });
});

describe('histogramQuantile', () => {
  test('baldes cumulativos: devolve o limite do primeiro balde que alcança o quantil', () => {
    const buckets = new Map<number, number>([
      [0.01, 50],
      [0.1, 90],
      [1, 100],
      [Number.POSITIVE_INFINITY, 100],
    ]);
    expect(histogramQuantile(buckets, 0.5)).toBe(0.01);
    expect(histogramQuantile(buckets, 0.9)).toBe(0.1);
    expect(histogramQuantile(buckets, 0.99)).toBe(1);
  });
  test('observação acima do último balde finito → +Inf; sem observações → undefined', () => {
    expect(histogramQuantile(new Map([[1, 0], [Number.POSITIVE_INFINITY, 3]]), 0.99)).toBe(Number.POSITIVE_INFINITY);
    expect(histogramQuantile(new Map([[1, 0], [Number.POSITIVE_INFINITY, 0]]), 0.99)).toBeUndefined();
  });
});
