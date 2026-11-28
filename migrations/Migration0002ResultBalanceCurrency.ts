import { Migration } from '@mikro-orm/migrations';

// Mesmo padrão da 0001: o SQL é a fonte (spec/02 § Migration 0002), lido do arquivo.
const sqlFile = (name: string): Promise<string> =>
  Bun.file(new URL(`./sql/${name}`, import.meta.url)).text();

export class Migration0002ResultBalanceCurrency extends Migration {
  override async up(): Promise<void> {
    this.addSql(await sqlFile('0002_result_balance_currency_and_reversal_resolved.up.sql'));
  }

  override async down(): Promise<void> {
    this.addSql(await sqlFile('0002_result_balance_currency_and_reversal_resolved.down.sql'));
  }
}
