import { NotFoundError } from '../../../application/errors';
import type { TransactionRunner } from '../../../application/ports';
import type { WalletLedgerEntry } from '../domain/ledger-entry';
import type { Wallet } from '../domain/wallet';
import { decodeLedgerCursor, encodeLedgerCursor, LEDGER_DEFAULT_LIMIT, LEDGER_MAX_LIMIT } from './ledger-cursor';

export interface LedgerPage {
  items: WalletLedgerEntry[];
  nextCursor: string | null;
}

/** Leituras sem lock, num fork próprio (spec/03: GET /wallets/:id e /ledger). */
export class WalletQueries {
  constructor(private readonly runner: TransactionRunner) {}

  async getWallet(walletId: string): Promise<Wallet> {
    const wallet = await this.runner.read((repos) => repos.wallets.findById(walletId));
    if (!wallet) throw new NotFoundError(`wallet ${walletId} não encontrada`);
    return wallet;
  }

  /** Ordem `wallet_version DESC`; busca `limit + 1` para saber se há próxima página. */
  async listLedger(walletId: string, options: { cursor?: string | undefined; limit?: number | undefined } = {}): Promise<LedgerPage> {
    const limit = options.limit ?? LEDGER_DEFAULT_LIMIT;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > LEDGER_MAX_LIMIT) {
      throw new RangeError(`limit fora de 1..${LEDGER_MAX_LIMIT}: ${limit}`);
    }
    const beforeVersion = options.cursor === undefined ? undefined : decodeLedgerCursor(options.cursor);
    return this.runner.read(async (repos) => {
      const wallet = await repos.wallets.findById(walletId);
      if (!wallet) throw new NotFoundError(`wallet ${walletId} não encontrada`);
      const rows = await repos.ledger.list(walletId, { beforeVersion, limit: limit + 1 });
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      const nextCursor = rows.length > limit && last ? encodeLedgerCursor(last.walletVersion) : null;
      return { items, nextCursor };
    });
  }
}
