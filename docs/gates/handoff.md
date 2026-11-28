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
- `docker-compose.yml` (dev): postgres 16, localstack (sqs), keycloak 26 (`start-dev --import-realm`, realm mínimo até G5), app escalável (`--scale app=3`). Healthchecks + `depends_on: service_healthy`. Imagens com tag de patch fixa.
- `docker-compose.test.yml` (ADR-008): `name: wagering-test`, **só infraestrutura, sem `app`**; portas 55432 (PG, banco `wagering_test`, tmpfs), 14566 (LocalStack), 18080/19000 (Keycloak no profile `auth`, fora até o G5). Valores em `.env.test`. A app sob teste roda no host via `Bun.spawn`.
- `infra/localstack/init-sqs.sh`: `wager-transactions.fifo`, `wager-transactions-dlq.fifo` (redrive `maxReceiveCount=5`), `wagering-events.fifo`.
- Bootstrap NestJS com Bun, `ConfigModule` com env validado por zod, `HealthModule` (`/health/live`, `/health/ready` com PG + SQS).
- MikroORM config + **uma migration `Migration0001Initial`** cujo `up()` executa `migrations/sql/0001_initial.up.sql` e `down()` executa o `.down.sql`. **Não reescrever o SQL** — ele é a fonte validada.
- Script `bun run test:schema` roda **só** contra o compose de testes (`wagering_test` na porta 55432) e aborta se `DATABASE_URL` apontar para outro banco (ADR-008 R2). `psql` via `docker compose -f docker-compose.test.yml exec postgres`, sem exigir psql no host. Env carregado por `bun --env-file=.env.test` no script (funciona em fish e bash).

### Não fazer ainda
Use cases, repositórios, controllers de negócio, consumer, outbox, auth.

### Não tocar
`src/**/domain/**`, `src/shared/**`, `test/unit/**` — fechados no G2. Mudança exige aprovação do arquiteto.

### Critério de saída
Testes (compose de testes):
`docker compose -f docker-compose.test.yml up -d --wait` → `bun run migration:up` → `bun run test:schema` verde → `bun run migration:down` (até zero) → `bun run migration:up`.

Health (compose de dev):
`docker compose up -d --wait` → `/health/live` 200 → `/health/ready` 200 → parar postgres → `/health/ready` 503 → subir → 200 → idem com localstack.

## Próximo: G3 (não autorizado ainda)
Repositórios (EntitySchema + mappers `rehydrate`), `ProcessWagerTransactionUseCase` conforme `design/01-use-cases.md` usando `settleWager()` do domínio, HTTP conforme `spec/03-api.md`, testes C1–C3.
