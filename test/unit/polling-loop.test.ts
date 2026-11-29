// ADR-012 passo 1: lote cheio ('more') começa o próximo ciclo sem o busyDelay; lote incompleto mantém a espera.
import { expect, test } from 'bun:test';
import { PollingLoop } from '../../src/infrastructure/workers/worker';

async function ticksIn(ms: number, result: boolean | 'more'): Promise<number> {
  let ticks = 0;
  const loop = new PollingLoop(
    async () => {
      ticks++;
      return result;
    },
    200,
    1_000,
    () => {},
  );
  loop.start();
  await Bun.sleep(ms);
  await loop.stop();
  return ticks;
}

test("'more' não espera o busyDelay entre ciclos", async () => {
  expect(await ticksIn(300, 'more')).toBeGreaterThan(20);
});

test('true (lote incompleto) espera o busyDelay de 200 ms', async () => {
  expect(await ticksIn(300, true)).toBeLessThanOrEqual(2);
});

test('false (vazio) espera o idleDelay de 1 s', async () => {
  expect(await ticksIn(300, false)).toBe(1);
});
