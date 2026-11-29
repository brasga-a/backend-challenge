import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';
import { pollUntil } from '../support/poll';

// Teste T5 (primeira parte) da análise da revisão do G1: com o PostgreSQL congelado, o /ready responde 503
// dentro do timeout de 1 s (design/03) e volta a 200 depois. Pausa o PostgreSQL compartilhado: os arquivos
// do bun test rodam em série, e o teste sempre despausa no fim.
// Teste de infraestrutura: não cria wallet, então dispensa assertLedgerConsistent (handoff do G3).
// respeita COMPOSE_PROJECT_NAME (compose de testes com outro nome de projeto; revisão A B3)
const project = process.env['COMPOSE_PROJECT_NAME'];
const compose = (...args: string[]) =>
  Bun.spawn(['docker', 'compose', ...(project ? ['-p', project] : []), '-f', 'docker-compose.test.yml', ...args, 'postgres'], {
    stdout: 'ignore',
    stderr: 'pipe',
  }).exited;

let app: RunningApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await compose('unpause');
  await app?.stop();
});

describe('/health/ready com PostgreSQL congelado', () => {
  test('503 em ~1 s com timeout no postgres, e 200 depois de despausar', async () => {
    expect(await compose('pause')).toBe(0);
    const started = performance.now();
    const res = await fetch(`${app.baseUrl}/health/ready`);
    const elapsed = performance.now() - started;
    expect(res.status).toBe(503);
    const body = (await res.json()) as { checks: { postgres: { status: string; error?: string } } };
    expect(body.checks.postgres.status).toBe('down');
    expect(body.checks.postgres.error).toBe('timeout após 1000 ms');
    expect(elapsed).toBeLessThan(1_500);

    expect(await compose('unpause')).toBe(0);
    await pollUntil(async () => ((await fetch(`${app.baseUrl}/health/ready`)).status === 200 ? true : undefined), {
      timeoutMs: 15_000,
      what: '/health/ready voltar a 200',
    });
  }, 30_000);
});
