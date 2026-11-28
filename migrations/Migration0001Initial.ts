import { Migration } from '@mikro-orm/migrations';

// O SQL validado (test/schema/schema-check.sql) é a fonte: lido do arquivo, nunca copiado.
// Arquivo inteiro num único comando: os corpos plpgsql ($$ … $$) não podem ser divididos por ';'.
const sqlFile = (name: string): Promise<string> =>
  Bun.file(new URL(`./sql/${name}`, import.meta.url)).text();

export class Migration0001Initial extends Migration {
  override async up(): Promise<void> {
    this.addSql(await sqlFile('0001_initial.up.sql'));
  }

  override async down(): Promise<void> {
    this.addSql(await sqlFile('0001_initial.down.sql'));
  }
}
