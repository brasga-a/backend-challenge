# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G2 domínio | ✅ fechado — `bun run test:unit` (153 testes), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| **G1 infra** | 🔨 **autorizado agora** |

## G1 — Infra e esqueleto (autorizado)

### Fazer
- `bun add` das dependências: NestJS (core, common, platform), MikroORM (core, postgresql, migrations), `@aws-sdk/client-sqs`, `pino`/`nestjs-pino`, `prom-client`, `jose`, `zod`; dev: `typescript`, `@types/bun`. Trocar `"types": ["node"]` por `["bun"]` no `tsconfig.json`.
- `docker-compose.yml` e `docker-compose.test.yml`: postgres 16, localstack (sqs), keycloak 26 (`start-dev --import-realm`, realm pode ficar mínimo até G5), app. Healthchecks + `depends_on: service_healthy`. App escalável (`--scale app=3`).
- `infra/localstack/init-sqs.sh`: `wager-transactions.fifo`, `wager-transactions-dlq.fifo` (redrive `maxReceiveCount=5`), `wagering-events.fifo`.
- Bootstrap NestJS com Bun, `ConfigModule` com env validado por zod, `HealthModule` (`/health/live`, `/health/ready` com PG + SQS).
- MikroORM config + **uma migration `Migration0001Initial`** cujo `up()` executa `migrations/sql/0001_initial.up.sql` e `down()` executa o `.down.sql`. **Não reescrever o SQL** — ele é a fonte validada.
- Script `bun run test:schema` rodando contra o postgres do compose.

### Não fazer ainda
Use cases, repositórios, controllers de negócio, consumer, outbox, auth.

### Não tocar
`src/**/domain/**`, `src/shared/**`, `test/unit/**` — fechados no G2. Mudança exige aprovação do arquiteto.

### Critério de saída
`docker compose up -d --wait` → `bun run migration:up` → `bun run test:schema` verde → `migration:down` → `migration:up` → `/health/ready` 200.

## Próximo: G3 (não autorizado ainda)
Repositórios (EntitySchema + mappers `rehydrate`), `ProcessWagerTransactionUseCase` conforme `design/01-use-cases.md` usando `settleWager()` do domínio, HTTP conforme `spec/03-api.md`, testes C1–C3.
