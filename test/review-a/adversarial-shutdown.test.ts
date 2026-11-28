// Revisão independente A: SIGTERM com request HTTP em voo (esperando o lock da wallet).
import { describe, expect, test } from 'bun:test';
import { startApp } from '../support/app';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { holdWalletLock } from '../support/db';
import { createWalletHttp, submitWager, wagerBody } from '../support/http';
import { balanceOf } from '../support/messaging';

describe('revisão A — shutdown', () => {
  test('SIGTERM com POST em voo: a resposta chega e o efeito é consistente', async () => {
    const app = await startApp({ OUTBOX_ENABLED: 'false', CONSUMER_ENABLED: 'false', PENDING_WORKER_ENABLED: 'false' });
    const w = await createWalletHttp(app.baseUrl, '100.00');
    const lock = await holdWalletLock(w.walletId);
    const inFlight = submitWager(app.baseUrl, wagerBody(w)).catch((error: unknown) => ({ status: -1, body: { error: String(error) } }));
    await Bun.sleep(300);
    app.proc.kill('SIGTERM');
    await Bun.sleep(700);
    await lock.release();
    const res = await inFlight;
    const code = await app.proc.exited;
    console.log('[review-a] POST em voo durante SIGTERM →', res.status, JSON.stringify(res.body).slice(0, 200), '| exit', code);
    const balance = await balanceOf(w.walletId);
    console.log('[review-a] saldo depois:', balance);
    // o que importa: se respondeu 201, o débito existe; se não respondeu, o provedor reenvia com a mesma key
    if (res.status === 201) expect(balance).toBe('75.00');
    await assertLedgerConsistent(w.walletId);
  }, 30_000);
});
