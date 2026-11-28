import { describe, expect, test } from 'bun:test';
import { LockTiming, type MonotonicClock } from '../../src/application/ports';

// ADR-001 R2; plano do G6, D7: espera = SELECT … FOR UPDATE; segurado = lock → fim da transação
const scripted = (...times: number[]): MonotonicClock => ({ nowSeconds: () => times.shift() ?? Number.NaN });

describe('LockTiming', () => {
  test('mede a espera do lock e o tempo segurado até o fim da transação', async () => {
    const events: string[] = [];
    const timing = new LockTiming(scripted(1, 1.2, 1.7), {
      lockAcquired: (s) => events.push(`wait ${s.toFixed(1)}`),
      lockReleased: (s) => events.push(`hold ${s.toFixed(1)}`),
    });
    expect(await timing.lock(async () => 'wallet')).toBe('wallet');
    timing.released();
    timing.released(); // idempotente
    expect(events).toEqual(['wait 0.2', 'hold 0.5']);
  });

  test('sem linha (wallet inexistente) não há lock: nada é medido', async () => {
    const events: string[] = [];
    const timing = new LockTiming(scripted(1, 2), { lockAcquired: () => events.push('wait'), lockReleased: () => events.push('hold') });
    expect(await timing.lock(async () => undefined)).toBeUndefined();
    timing.released();
    expect(events).toEqual([]);
  });

  test('lock que falhou (timeout) não registra espera nem segurado', async () => {
    const events: string[] = [];
    const timing = new LockTiming(scripted(1), { lockAcquired: () => events.push('wait'), lockReleased: () => events.push('hold') });
    await expect(timing.lock(async () => Promise.reject(new Error('55P03')))).rejects.toThrow('55P03');
    timing.released();
    expect(events).toEqual([]);
  });
});
