import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type RunningApp, startApp } from '../support/app';

// Teste T7 da análise da revisão do G1: contrato das rotas de health com a app real.
// Teste de infraestrutura: não cria wallet, então dispensa assertLedgerConsistent (handoff do G3).
let app: RunningApp;
beforeAll(async () => {
  app = await startApp();
}, 30_000);
afterAll(async () => {
  await app?.stop();
});

describe('health', () => {
  test('/health/live responde 200 { status: ok }', async () => {
    const res = await fetch(`${app.baseUrl}/health/live`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  test('/health/ready responde 200 com PostgreSQL e SQS up', async () => {
    const res = await fetch(`${app.baseUrl}/health/ready`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; checks: Record<string, { status: string }> };
    expect(body.status).toBe('ok');
    expect(body.checks['postgres']?.status).toBe('up');
    expect(body.checks['sqs']?.status).toBe('up');
  });
});
