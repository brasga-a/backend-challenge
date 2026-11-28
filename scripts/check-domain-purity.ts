/**
 * Gate G2: nenhum arquivo em `domain/` (nem `src/shared/`) importa framework, ORM, driver ou SDK,
 * e nenhum usa `number` para dinheiro via parseFloat/Number()/toFixed.
 * Uso: bun run check:domain-purity
 */
import { Glob } from 'bun';

const FORBIDDEN_IMPORTS = [/from ['"]@nestjs\//, /from ['"]@mikro-orm\//, /from ['"]pg['"]/, /from ['"]@aws-sdk\//];
const FORBIDDEN_MONEY = [/parseFloat\(/, /\bNumber\(/, /\.toFixed\(/];

const files = [
  ...new Glob('src/**/domain/**/*.ts').scanSync('.'),
  ...new Glob('src/shared/**/*.ts').scanSync('.'),
];

const violations: string[] = [];
for (const file of files) {
  const lines = (await Bun.file(file).text()).split('\n');
  lines.forEach((line, i) => {
    for (const re of [...FORBIDDEN_IMPORTS, ...FORBIDDEN_MONEY]) {
      if (re.test(line)) violations.push(`${file}:${i + 1}: ${line.trim()}`);
    }
  });
}

if (violations.length > 0) {
  console.error(`domain purity: ${violations.length} violation(s)\n${violations.join('\n')}`);
  process.exit(1);
}
console.log(`domain purity: OK (${files.length} files)`);
