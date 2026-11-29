import { newId, testDb } from './db';
import type { WalletRef } from './http';
import { type WagerMessageData, wagerMessage } from './sqs';

/** Dados de uma aposta pela fila para a wallet (BET de 25.00 por padrão). */
export function messageData(w: WalletRef, o: Partial<WagerMessageData> = {}): WagerMessageData {
  const externalTransactionId = o.externalTransactionId ?? `ext-${newId()}`;
  return {
    providerId: 'provider-a',
    externalTransactionId,
    idempotencyKey: `provider-a:${externalTransactionId}`,
    playerId: w.playerId,
    walletId: w.walletId,
    roundId: 'round-1',
    gameId: 'fortune-chimp',
    kind: 'BET',
    money: { amount: '25.00', currency: 'BRL' },
    ...o,
  };
}

export function newMessage(w: WalletRef, o: Partial<WagerMessageData> = {}, messageId = `msg-${newId()}`) {
  return wagerMessage(messageId, messageData(w, o));
}

export async function balanceOf(walletId: string): Promise<string> {
  const [row] = (await testDb()`select balance_amount::text as amount from wallets where id = ${walletId}`) as { amount: string }[];
  if (!row) throw new Error(`wallet ${walletId} não existe`);
  return row.amount;
}

export async function txCount(walletId: string, kind?: string): Promise<number> {
  const sql = testDb();
  const rows = (kind === undefined
    ? await sql`select count(*)::int as n from wager_transactions where wallet_id = ${walletId}`
    : await sql`select count(*)::int as n from wager_transactions where wallet_id = ${walletId} and kind = ${kind}::wager_kind`) as { n: number }[];
  return rows[0]?.n ?? 0;
}

export async function ledgerCount(walletId: string): Promise<number> {
  const [row] = (await testDb()`select count(*)::int as n from wallet_ledger_entries where wallet_id = ${walletId}`) as { n: number }[];
  return row?.n ?? 0;
}

export async function inboxRow(messageId: string): Promise<{ payload_hash: string; processed_at: Date | null } | undefined> {
  const [row] = (await testDb()`
    select payload_hash, processed_at from inbox_messages
     where consumer_name like 'wager-transactions-consumer:%' and message_id = ${messageId}
  `) as { payload_hash: string; processed_at: Date | null }[];
  return row;
}

export async function txByExternal(providerId: string, externalTransactionId: string) {
  const [row] = (await testDb()`
    select id, status::text as status, failure_code, attempts, next_attempt_at
      from wager_transactions where provider_id = ${providerId} and external_transaction_id = ${externalTransactionId}
  `) as { id: string; status: string; failure_code: string | null; attempts: number; next_attempt_at: Date | null }[];
  return row;
}
