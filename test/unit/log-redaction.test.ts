import { describe, expect, test } from 'bun:test';
import { Writable } from 'node:stream';
import { createLogger, describeError, REDACTED } from '../../src/infrastructure/log';
import { addLogContext, runWithLogContext } from '../../src/infrastructure/log-context';
import { InvalidMoneyError } from '../../src/shared/errors';
import { Money } from '../../src/shared/money';

// design/03; plano do G6, D2–D3: JSON com level em texto, contexto do ALS e redação de dados sensíveis
function capture() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      for (const line of String(chunk).split('\n')) if (line.trim().length > 0) lines.push(JSON.parse(line) as Record<string, unknown>);
      done();
    },
  });
  return { lines, logger: createLogger({ level: 'debug', instanceId: 'test-1', destination: stream }) };
}

describe('logger', () => {
  test('linha JSON com level em texto, msg, time ISO, pid e instanceId', () => {
    const { lines, logger } = capture();
    logger.info({ eventId: 'e1' }, 'outbox.published');
    const [line] = lines;
    expect(line?.['level']).toBe('info');
    expect(line?.['msg']).toBe('outbox.published');
    expect(line?.['instanceId']).toBe('test-1');
    expect(line?.['pid']).toBe(process.pid);
    expect(typeof line?.['time']).toBe('string');
    expect(Number.isNaN(Date.parse(String(line?.['time'])))).toBe(false);
    expect(line?.['eventId']).toBe('e1');
  });

  test('redige tokens, Authorization, valores e corpos, inclusive um nível abaixo', () => {
    const { lines, logger } = capture();
    logger.info(
      {
        authorization: 'Bearer abc.def.ghi',
        token: 'abc.def.ghi',
        headers: { authorization: 'Bearer abc.def.ghi' },
        req: { headers: { authorization: 'Bearer abc.def.ghi' } },
        money: { amount: '73.19', currency: 'BRL' },
        amount: '73.19',
        balance: { amount: '975.00', currency: 'BRL' },
        body: { providerId: 'p', money: { amount: '73.19' } },
        payload: { x: 1 },
        nested: { amount: '73.19', token: 't', money: 'm' },
      },
      'x',
    );
    const text = JSON.stringify(lines[0]);
    expect(text).not.toContain('abc.def.ghi');
    expect(text).not.toContain('73.19');
    expect(text).not.toContain('975.00');
    expect(lines[0]?.['authorization']).toBe(REDACTED);
    expect(lines[0]?.['headers']).toEqual({ authorization: REDACTED });
    expect(lines[0]?.['nested']).toEqual({ amount: REDACTED, token: REDACTED, money: REDACTED });
  });

  test('contexto do AsyncLocalStorage entra na linha e não vaza entre unidades concorrentes', async () => {
    const { lines, logger } = capture();
    await Promise.all(
      ['a', 'b'].map((id) =>
        runWithLogContext({ correlationId: `corr-${id}` }, async () => {
          await Bun.sleep(id === 'a' ? 10 : 1);
          addLogContext({ transactionId: `tx-${id}` });
          await Bun.sleep(1);
          logger.info({ unit: id }, 'step');
        }),
      ),
    );
    logger.info('fora');
    const byUnit = Object.fromEntries(lines.filter((l) => l['msg'] === 'step').map((l) => [l['unit'], l]));
    expect(byUnit['a']?.['correlationId']).toBe('corr-a');
    expect(byUnit['a']?.['transactionId']).toBe('tx-a');
    expect(byUnit['b']?.['correlationId']).toBe('corr-b');
    expect(byUnit['b']?.['transactionId']).toBe('tx-b');
    const outside = lines.find((l) => l['msg'] === 'fora');
    expect(outside?.['correlationId']).toBeUndefined();
  });

  test('campo explícito vence o do contexto', () => {
    const { lines, logger } = capture();
    runWithLogContext({ walletId: 'w-ctx' }, () => logger.info({ walletId: 'w-call' }, 'x'));
    expect(lines[0]?.['walletId']).toBe('w-call');
  });

  test('describeError não carrega o valor de InvalidMoneyError', () => {
    let caught: unknown;
    try {
      Money.fromStored('12.3', 'BRL');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidMoneyError);
    expect(describeError(caught)).not.toContain('12.3');
    expect(describeError(new Error('boom'))).toBe('Error: boom');
  });
});
