// Roda test/schema/schema-check.sql SÓ no banco do compose de testes (ADR-008 R2).
// psql dentro do container (sem psql no host). Env por `bun --env-file=.env.test`.
export {};
const TEST_DATABASE = ':55432/wagering_test';
const SUCCESS_MARK = 'SCHEMA CHECK: ALL PASSED';

const databaseUrl = process.env['DATABASE_URL'] ?? '';
if (!databaseUrl.includes(TEST_DATABASE)) {
  console.error(
    `test:schema: DATABASE_URL precisa apontar para o compose de testes (${TEST_DATABASE}); abortado sem executar SQL`,
  );
  process.exit(1);
}

const proc = Bun.spawn(
  [
    'docker', 'compose', '-f', 'docker-compose.test.yml',
    'exec', '-T', 'postgres',
    'psql', '-U', 'wagering', '-d', 'wagering_test', '-v', 'ON_ERROR_STOP=1', '-f', '-',
  ],
  { stdin: Bun.file('test/schema/schema-check.sql'), stdout: 'pipe', stderr: 'inherit' },
);

const output = await new Response(proc.stdout).text();
process.stdout.write(output);
const code = await proc.exited;

if (code !== 0) {
  console.error(`test:schema: psql saiu com ${code} (migration aplicada? rode \`bun run migration:up\`)`);
  process.exit(code);
}
if (!output.includes(SUCCESS_MARK)) {
  console.error(`test:schema: saída sem "${SUCCESS_MARK}"`);
  process.exit(1);
}
