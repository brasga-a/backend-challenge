import { Migration } from '@mikro-orm/migrations';

// Mesmo padrão da 0001/0002: o SQL é a fonte (spec/02 § Migration 0003), lido do arquivo.
const sqlFile = (name: string): Promise<string> =>
  Bun.file(new URL(`./sql/${name}`, import.meta.url)).text();

export class Migration0003SingleSettlementWalletOwner extends Migration {
  override async up(): Promise<void> {
    this.addSql(await sqlFile('0003_single_settlement_and_wallet_owner.up.sql'));
  }

  override async down(): Promise<void> {
    this.addSql(await sqlFile('0003_single_settlement_and_wallet_owner.down.sql'));
  }
}
