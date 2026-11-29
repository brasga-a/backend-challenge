import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { InvariantViolationError } from '../../../application/errors';
import type { LedgerRepository, WalletRepository } from '../../../application/ports';
import type { WalletLedgerEntry } from '../domain/ledger-entry';
import type { Wallet } from '../domain/wallet';
import { LedgerEntryMapper, WalletMapper } from './wallet.mapper';
import { LedgerEntrySchema, WalletSchema } from './wallet.rows';

/** Recebe o `em` do callback de `em.transactional()` (ou de um fork de leitura), nunca o EM injetado (ADR-002 R7). */
export class MikroOrmWalletRepository implements WalletRepository {
  constructor(private readonly em: EntityManager) {}

  async lockById(id: string): Promise<Wallet | undefined> {
    const row = await this.em.findOne(WalletSchema, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    return row ? WalletMapper.toDomain(row) : undefined;
  }

  async findById(id: string): Promise<Wallet | undefined> {
    const row = await this.em.findOne(WalletSchema, { id }, { refresh: true });
    return row ? WalletMapper.toDomain(row) : undefined;
  }

  async insert(wallet: Wallet): Promise<void> {
    await this.em.insert(WalletSchema, WalletMapper.toRow(wallet));
  }

  async updateBalance(wallet: Wallet, expectedVersion: number): Promise<void> {
    const row = WalletMapper.toRow(wallet);
    const affected = await this.em.nativeUpdate(
      WalletSchema,
      { id: wallet.id, version: expectedVersion },
      { balanceAmount: row.balanceAmount, version: row.version, updatedAt: row.updatedAt },
    );
    if (affected !== 1) {
      throw new InvariantViolationError(
        `UPDATE da wallet ${wallet.id} com version ${expectedVersion} afetou ${affected} linhas (esperado 1)`,
      );
    }
  }

  async saveOwner(wallet: Wallet): Promise<void> {
    const owner = wallet.ownerProviderId;
    if (owner === undefined) throw new InvariantViolationError(`wallet ${wallet.id} sem dono para gravar`);
    const affected = await this.em.nativeUpdate(WalletSchema, { id: wallet.id, ownerProviderId: null }, { ownerProviderId: owner });
    if (affected !== 1) {
      throw new InvariantViolationError(`dono da wallet ${wallet.id} já definido (UPDATE afetou ${affected} linhas)`);
    }
  }
}

export class MikroOrmLedgerRepository implements LedgerRepository {
  constructor(private readonly em: EntityManager) {}

  async insert(entry: WalletLedgerEntry): Promise<void> {
    await this.em.insert(LedgerEntrySchema, LedgerEntryMapper.toRow(entry));
  }

  async list(walletId: string, options: { beforeVersion?: number | undefined; limit: number }): Promise<WalletLedgerEntry[]> {
    const where =
      options.beforeVersion === undefined ? { walletId } : { walletId, walletVersion: { $lt: options.beforeVersion } };
    const rows = await this.em.find(LedgerEntrySchema, where, {
      orderBy: { walletVersion: 'desc' },
      limit: options.limit,
      refresh: true,
    });
    return rows.map((row) => LedgerEntryMapper.toDomain(row));
  }
}
