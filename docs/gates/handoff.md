# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 10:21 BRT por autorização escrita do arquiteto (aprovação do plano do G3, D1–D8).

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit` (210 testes após o reforço por mutation testing), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| **G3 persistência + HTTP** | 🔨 **autorizado agora** |

## G3 — Persistência + HTTP (autorizado)

Plano aprovado: [`../plans/2026-11-28-plano-g3.md`](../plans/2026-11-28-plano-g3.md). Passo a passo: `roadmap.md` § G3 (G3.0–G3.9), na ordem do plano (passo 0 de preparação; `assertLedgerConsistent` antecipado para antes do primeiro teste de integração).

### Fazer
- **Preparação (revisão do G1):** guarda única do banco de testes em `scripts/lib/test-env-guard.ts` (URL completa: host local, porta 55432, nome exato `wagering_test`; nenhuma `MIKRO_ORM_*` no env; `current_database()` antes do `down`), usada por `scripts/migrate.ts`, `scripts/test-schema.ts` e pelo preload. O `down` só roda no banco de testes, qualquer que seja o `NODE_ENV`; o `up` continua livre (serviço `migrate` do compose de dev). Timeout do `/health/ready` em 1 s (`design/03`).
- **Migration 0002** conforme `spec/02-database.md`, com `up` e `down`, e os 2 casos novos em `schema-check.sql`.
- **Preload dos testes** (`bunfig.toml` → `test/support/setup.ts`, ADR-008): lê o `.env.test` e **sobrescreve** `process.env`; aborta se o banco não for o de testes ou se `SQS_ENDPOINT` não for a porta 14566; roda `migration:up` uma vez; cria e apaga as filas da execução. `bun run test:unit` continua rodando sem infraestrutura.
- **`assertLedgerConsistent`** (`design/04`), validado com e sem OPENING, wallet vazia e divergência forjada.
- `EntitySchema` sobre tipos de linha + mappers `rehydrate`/`Money.fromStored` (ADR-002); repositórios com o `em` do callback de `em.transactional()`, `SELECT … FOR UPDATE` como primeira leitura (ADR-001), `UPDATE … WHERE version` com `affectedRows === 1`.
- `allowGlobalContext: false` explícito e recusa de qualquer variável `MIKRO_ORM_*` no `env.schema.ts`.
- `CreateWalletUseCase` + consultas (wallet, transação, ledger com cursor).
- `ProcessWagerTransactionUseCase` conforme `design/01-use-cases.md`, usando `settleWager()`; idempotência em 2 camadas (ADR-004, 5 casos); retry único de `23505` em fork novo; `FAILED` em transação nova (ADR-010); outbox gravada na **mesma** transação, sem publicar. A assinatura aceita `inbox?`, mas o ramo da inbox fica para o G4.
- HTTP conforme `spec/03-api.md` (zod strict, envelope de erro, `X-Correlation-Id`, 503 com `Retry-After`), sem auth.
- Testes de integração (atomicidade, 409, 422, 400, 503, 500, 202) e concorrência C1–C3.

### Pode tocar (exceções ao congelamento do G2)
- **Arquivos novos** em `test/unit/` para funções puras da camada `application` e dos scripts (guarda, mappers, cursor, classificação de idempotência, tradutor de erros, mapeamento HTTP). Os 6 arquivos do G2 em `test/unit/` continuam congelados.
- Em `src/**/domain/**`, **só** a troca de `throw new Error` por `InvalidTransactionStateError` em `wager-settlement.ts` e `events/wagering-events.ts`.

### Não fazer ainda
Consumer SQS, ramo da inbox, `OutboxPublisher`, `PendingReferenceWorker`, `HTTP_ENABLED=false`, auth, métricas, reconciliação, pool dedicado ao health (P6), `query_timeout` global.

### Não tocar
`src/**/domain/**` e `src/shared/**` (salvo a exceção acima) e os arquivos existentes de `test/unit/**`. Mudança exige aprovação do arquiteto.

### Regras específicas do G3
- Todo teste de integração e concorrência que cria wallet termina em `assertLedgerConsistent`. Testes de infraestrutura que não criam wallet (guarda, health, boot) estão dispensados.

### Critério de saída
Compose de testes do zero:
`docker compose -f docker-compose.test.yml down -v` → `up -d --wait` → `bun run migration:up` → `bun run test:schema` verde → `bun run test:unit` → `bun run test:integration` → `bun run test:concurrency` (C1, C2, C3) → `bun run typecheck` → `bun run check:domain-purity`. Todos verdes; roadmap G3.0–G3.9 `[x]`.

## Próximo: G4 (não autorizado ainda)
Consumer SQS com inbox na mesma transação, `OutboxPublisher` com `SKIP LOCKED`, `PendingReferenceWorker`, `HTTP_ENABLED=false`, healthcheck do LocalStack, C4–C8.
