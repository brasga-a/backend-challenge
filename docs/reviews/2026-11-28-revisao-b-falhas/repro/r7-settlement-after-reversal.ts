// R7 (revisão B): regras de liquidação que o enunciado não fecha. (a) BET → REFUND → WIN da mesma BET;
// (b) BET → LOSS → WIN da mesma BET; (c) dois WIN para a mesma BET. Registra o que o sistema aceita hoje.
//   bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r7-settlement-after-reversal.ts
import { applyTestEnv } from '../../../../test/support/test-env';
await applyTestEnv();
const { startApp } = await import('../../../../test/support/app');
const { createWalletHttp, submitWager, wagerBody } = await import('../../../../test/support/http');
const { assertLedgerConsistent } = await import('../../../../test/support/assert-ledger-consistent');
const { createScopedQueues, deleteRunQueues, testSqsClient } = await import('../../../../test/support/sqs');
const sqs = testSqsClient();
const queues = await createScopedQueues(sqs, `reviewb-r7-${Date.now().toString(36)}`);
const app = await startApp({ ...queues.env, OUTBOX_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false', CONSUMER_ENABLED: 'false' });
const m = (amount: string) => ({ amount, currency: 'BRL' });
async function flow(name: string, steps: { kind: string; amount: string; ref?: boolean }[]) {
  const w = await createWalletHttp(app.baseUrl, '100.00');
  const bet = wagerBody(w, { money: m('10.00') });
  const out = [`BET ${(await submitWager(app.baseUrl, bet)).status}`];
  let last: Record<string, unknown> = {};
  for (const s of steps) {
    const r = await submitWager(app.baseUrl, wagerBody(w, { kind: s.kind, money: m(s.amount), referenceExternalTransactionId: bet['externalTransactionId'] }));
    last = r.body;
    out.push(`${s.kind} ${r.status}${r.body['failureCode'] ? `/${r.body['failureCode']}` : ''}`);
  }
  console.log(`[r7] ${name}: ${out.join(' → ')}; saldo final ${(last['balance'] as { amount: string })?.amount}`);
  await assertLedgerConsistent(w.walletId);
}
await flow('BET 10 → REFUND → WIN 50', [{ kind: 'REFUND', amount: '10.00' }, { kind: 'WIN', amount: '50.00' }]);
await flow('BET 10 → LOSS → WIN 50', [{ kind: 'LOSS', amount: '0.00' }, { kind: 'WIN', amount: '50.00' }]);
await flow('BET 10 → WIN 50 → WIN 50', [{ kind: 'WIN', amount: '50.00' }, { kind: 'WIN', amount: '50.00' }]);
await app.stop();
await deleteRunQueues(sqs, queues);
process.exit(0);
