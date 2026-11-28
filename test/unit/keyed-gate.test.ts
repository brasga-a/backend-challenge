import { expect, test } from 'bun:test';
import { LockTimeoutError } from '../../src/application/errors';
import { KeyedGate } from '../../src/database/keyed-gate';

test('uma por chave, em ordem de chegada; chaves diferentes em paralelo; libera a chave no fim', async () => {
  const gate = new KeyedGate(1_000);
  const order: string[] = [];
  const job = (name: string, ms: number) => async () => {
    order.push(`${name}+`);
    await Bun.sleep(ms);
    order.push(`${name}-`);
    return name;
  };
  const results = await Promise.all([gate.run('a', job('a1', 30)), gate.run('a', job('a2', 10)), gate.run('b', job('b1', 5))]);
  expect(results).toEqual(['a1', 'a2', 'b1']);
  expect(order.indexOf('a1-')).toBeLessThan(order.indexOf('a2+'));
  expect(order.indexOf('b1+')).toBeLessThan(order.indexOf('a1-'));
  expect(gate.activeKeys()).toBe(0);
});

test('quem espera mais que o prazo recebe LOCK_TIMEOUT e sai da fila', async () => {
  const gate = new KeyedGate(50);
  const slow = gate.run('a', () => Bun.sleep(200));
  const waiting = gate.run('a', async () => 'nunca').catch((e: unknown) => e);
  expect(await waiting).toBeInstanceOf(LockTimeoutError);
  await slow;
  expect(gate.activeKeys()).toBe(0);
});

test('erro no trabalho também libera a chave', async () => {
  const gate = new KeyedGate(1_000);
  await gate.run('a', async () => {
    throw new Error('x');
  }).catch(() => undefined);
  expect(await gate.run('a', async () => 'ok')).toBe('ok');
  expect(gate.activeKeys()).toBe(0);
});
