import { Money } from '../../src/shared/money';
import { testDb } from './db';

interface WalletRow {
  balance_amount: string;
  currency: string;
  version: number;
}
interface EntryRow {
  wallet_version: number;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  balance_before: string;
  balance_after: string;
  kind: string;
}

/**
 * Helper universal (design/04): chamado no fim de todo teste de integração e concorrência que cria wallet.
 * - wallet.balance == Σ CREDIT − Σ DEBIT (INV-F12);
 * - cadeia balance_before/balance_after contínua, começando em 0;
 * - versões contíguas a partir da primeira: 1 com OPENING, 2 se a wallet abriu com 0 (R15);
 * - última wallet_version do ledger == wallet.version (INV-F03, INV-F14);
 * - wallet sem lançamentos ⇒ version == 1 e saldo 0.
 */
export async function assertLedgerConsistent(...walletIds: string[]): Promise<void> {
  if (walletIds.length === 0) throw new Error('assertLedgerConsistent: nenhuma wallet informada');
  const problems: string[] = [];
  for (const walletId of walletIds) problems.push(...(await checkWallet(walletId)).map((p) => `${walletId}: ${p}`));
  if (problems.length > 0) throw new Error(`ledger inconsistente:\n- ${problems.join('\n- ')}`);
}

async function checkWallet(walletId: string): Promise<string[]> {
  const sql = testDb();
  const [wallet] = (await sql`
    select balance_amount::text as balance_amount, currency, version from wallets where id = ${walletId}
  `) as WalletRow[];
  if (wallet === undefined) return ['wallet não existe'];
  const entries = (await sql`
    select e.wallet_version, e.direction, e.amount::text as amount,
           e.balance_before::text as balance_before, e.balance_after::text as balance_after, t.kind::text as kind
      from wallet_ledger_entries e join wager_transactions t on t.id = e.transaction_id
     where e.wallet_id = ${walletId}
     order by e.wallet_version
  `) as EntryRow[];

  const currency = wallet.currency.trim();
  const balance = Money.fromStored(wallet.balance_amount, currency);
  const problems: string[] = [];

  if (entries.length === 0) {
    if (wallet.version !== 1) problems.push(`sem lançamentos, mas version = ${wallet.version} (esperado 1)`);
    if (!balance.isZero()) problems.push(`sem lançamentos, mas saldo = ${balance.toString()} (esperado 0.00)`);
    return problems;
  }

  const first = entries[0] as EntryRow;
  const expectedFirstVersion = first.kind === 'OPENING' ? 1 : 2;
  if (first.wallet_version !== expectedFirstVersion) {
    problems.push(`primeira versão do ledger = ${first.wallet_version} (esperado ${expectedFirstVersion}, kind ${first.kind})`);
  }

  let sum = Money.zero(currency);
  let previousAfter = Money.zero(currency);
  let previousVersion = first.wallet_version - 1;
  for (const e of entries) {
    const amount = Money.fromStored(e.amount, currency);
    const before = Money.fromStored(e.balance_before, currency);
    const after = Money.fromStored(e.balance_after, currency);
    if (e.wallet_version !== previousVersion + 1) {
      problems.push(`versão ${e.wallet_version} depois de ${previousVersion} (buraco ou repetição)`);
    }
    if (!before.equals(previousAfter)) {
      problems.push(`v${e.wallet_version}: balance_before ${before.toString()} ≠ balance_after anterior ${previousAfter.toString()}`);
    }
    sum = e.direction === 'CREDIT' ? sum.add(amount) : sum.subtract(amount);
    previousAfter = after;
    previousVersion = e.wallet_version;
  }

  if (!sum.equals(balance)) problems.push(`saldo ${balance.toString()} ≠ Σ ledger ${sum.toString()}`);
  if (!previousAfter.equals(balance)) problems.push(`saldo ${balance.toString()} ≠ último balance_after ${previousAfter.toString()}`);
  if (previousVersion !== wallet.version) problems.push(`wallet.version ${wallet.version} ≠ última versão do ledger ${previousVersion}`);
  return problems;
}
