import { Migration } from '@mikro-orm/migrations';

// Mesmo padrão da 0001–0003: o SQL é a fonte (spec/02 § Migration 0004), lido do arquivo.
const sqlFile = (name: string): Promise<string> =>
  Bun.file(new URL(`./sql/${name}`, import.meta.url)).text();

export class Migration0004OutboxPendingIndex extends Migration {
  override async up(): Promise<void> {
    this.addSql(await sqlFile('0004_outbox_pending_index.up.sql'));
  }

  override async down(): Promise<void> {
    this.addSql(await sqlFile('0004_outbox_pending_index.down.sql'));
  }
}
