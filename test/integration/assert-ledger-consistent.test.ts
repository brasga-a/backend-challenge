import { describe, expect, test } from 'bun:test';
import { assertLedgerConsistent } from '../support/assert-ledger-consistent';
import { newId, testDb } from '../support/db';

// Valida o próprio helper (design/04; roadmap G3.7; R15). As linhas são gravadas direto em SQL porque
// o helper precisa ser provado antes dos use cases existirem. Cada teste usa wallets novas.
const sql = testDb();

async function wallet(balance: string, version: number): Promise<string> {
  const id = newId();
  await sql`insert into wallets (id, player_id, currency, balance_amount, version) values (${id}, ${newId()}, 'BRL', ${balance}, ${version})`;
  return id;
}

async function entry(
  walletId: string,
  kind: 'OPENING' | 'BET' | 'WIN',
  version: number,
  direction: 'DEBIT' | 'CREDIT',
  amount: string,
  before: string,
  after: string,
): Promise<void> {
  const txId = newId();
  const provider = kind === 'OPENING' ? 'internal' : 'provider-a';
  const ext = `${kind}-${txId}`;
  await sql`
    insert into wager_transactions (id, provider_id, external_transaction_id, idempotency_key, payload_hash, wallet_id, player_id,
      round_id, game_id, kind, amount, currency, status, result_balance_amount, result_balance_currency, processed_at)
    select ${txId}, ${provider}, ${ext}, ${ext}, repeat('a', 64), id, player_id, 'r', 'g', ${kind}::wager_kind, ${amount}, 'BRL',
      'PROCESSED', ${after}, 'BRL', now() from wallets where id = ${walletId}`;
  await sql`
    insert into wallet_ledger_entries (id, wallet_id, transaction_id, wallet_version, direction, amount, currency, balance_before, balance_after)
    values (${newId()}, ${walletId}, ${txId}, ${version}, ${direction}::ledger_direction, ${amount}, 'BRL', ${before}, ${after})`;
}

describe('assertLedgerConsistent', () => {
  test('wallet aberta com saldo (OPENING na versão 1) e uma BET', async () => {
    const id = await wallet('75.00', 2);
    await entry(id, 'OPENING', 1, 'CREDIT', '100.00', '0.00', '100.00');
    await entry(id, 'BET', 2, 'DEBIT', '25.00', '100.00', '75.00');
    await assertLedgerConsistent(id);
  });

  test('wallet aberta com 0: primeiro lançamento é a versão 2 (R15)', async () => {
    const id = await wallet('50.00', 2);
    await entry(id, 'WIN', 2, 'CREDIT', '50.00', '0.00', '50.00');
    await assertLedgerConsistent(id);
  });

  test('wallet vazia: versão 1 e saldo 0', async () => {
    await assertLedgerConsistent(await wallet('0.00', 1));
  });

  test('falha com saldo forjado sem lançamento', async () => {
    const id = await wallet('100.00', 2);
    await entry(id, 'OPENING', 1, 'CREDIT', '100.00', '0.00', '100.00');
    await sql`update wallets set balance_amount = 90.00 where id = ${id}`;
    await expect(assertLedgerConsistent(id)).rejects.toThrow(/Σ ledger 100.00/);
  });

  test('falha com versão da wallet adiantada em relação ao ledger', async () => {
    const id = await wallet('100.00', 3);
    await entry(id, 'OPENING', 1, 'CREDIT', '100.00', '0.00', '100.00');
    await expect(assertLedgerConsistent(id)).rejects.toThrow(/wallet.version 3/);
  });

  test('falha com primeira versão errada (wallet aberta com 0 lançando na versão 1)', async () => {
    const id = await wallet('50.00', 1);
    await entry(id, 'WIN', 1, 'CREDIT', '50.00', '0.00', '50.00');
    await expect(assertLedgerConsistent(id)).rejects.toThrow(/primeira versão/);
  });

  test('falha com wallet vazia mas versão > 1', async () => {
    await expect(assertLedgerConsistent(await wallet('0.00', 2))).rejects.toThrow(/version = 2/);
  });
});
