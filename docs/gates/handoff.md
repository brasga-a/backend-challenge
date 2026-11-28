# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 11:20 BRT por pedido escrito do arquiteto ("Atualize o handoff"), após o merge do G3 na `main` (PR #3).
> Atualizado em 2026-11-28 11:38 BRT por pedido escrito do arquiteto ("Aprovo do D1 a D12, pode alterar o handoff e implementar"): plano do G4 aprovado.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit` (210 testes após o reforço por mutation testing), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| G3 persistência + HTTP | ✅ fechado — merge na `main` (PR #3); evidência em `docs/reviews/2026-11-28-evidencia-g3.md` |
| **G4 mensageria e falhas** | 🔨 **autorizado agora** |

## G4 — Mensageria e falhas (autorizado)

Passo a passo: `roadmap.md` § G4 (G4.1–G4.8). Decisões já tomadas: ADR-004 (inbox), ADR-005 (publisher, `SKIP LOCKED`, lote 10), ADR-009 (lease/TTL das pendências), ADR-011 (consumer, destino por falha, DLQ, shutdown), `spec/04` (eventos v1), `design/02` (mensageria e fault injection). Plano aprovado: [`docs/plans/2026-11-28-plano-g4.md`](../plans/2026-11-28-plano-g4.md) (D1–D12 na recomendação). Métricas do G4 só como ganchos e log; `prom-client` e `/metrics` no G6. Env de tempo (D3) só honradas com `NODE_ENV=test`.

### Fazer
- **Consumer SQS** chamando o **mesmo** `ProcessWagerTransactionUseCase`; ramo da inbox na mesma transação, depois do lock da wallet, com hash de envelope (ADR-004 Decision 1); ack só depois do commit.
- **Classificação de erro** do consumer (negócio → ack; transitório → visibilidade com backoff; permanente → DLQ), limite de tentativas e `WALLET_NOT_FOUND` conforme ADR-011.
- **Shutdown gracioso:** SIGTERM para de receber e drena as mensagens em voo.
- **`OutboxPublisher`** com `FOR UPDATE SKIP LOCKED` (ADR-005); `published_at` só por evento confirmado pelo SQS.
- **`PendingReferenceWorker`** com claim/lease, backoff, limite de tentativas, TTL e evento (ADR-009).
- Flags `HTTP_ENABLED`, `CONSUMER_ENABLED`, `OUTBOX_ENABLED`, `PENDING_WORKER_ENABLED` honradas no boot.
- **Fault injection** (`crash_after_commit_before_ack`, `crash_after_publish_before_mark`), só em `NODE_ENV=test`.
- Integração (redelivery, retry/DLQ, publishers concorrentes, restart) e concorrência C4–C8.

### Pode tocar
- Arquivos novos em `test/unit/` para funções puras da `application` e da mensageria.
- Helpers novos ou ampliados em `test/support/` (filas por arquivo de teste, `startApp` com prontidão por stdout e `kill`).
- Código do G3 fora de `domain/` quando o G4 exigir (ex.: ramo `inbox?` do use case, módulos Nest, `main.ts`), sem mudar o contrato HTTP de `spec/03`.

### Não fazer ainda
Auth (G5), métricas e reconciliação (G6), README final e teste de carga (G7), fast path de replay sem lock (ADR-001/ADR-004 R7), pool dedicado ao health (P6).

### Não tocar
`src/**/domain/**`, `src/shared/**` e os arquivos existentes de `test/unit/**`. Mudança exige aprovação do arquiteto.

### Regras específicas do G4
- Todo teste de integração e concorrência que cria wallet termina em `assertLedgerConsistent`. Testes de infraestrutura que não criam wallet estão dispensados.
- Nenhuma chamada ao SQS dentro de `em.transactional()` financeiro (INV-C04); só o `OutboxPublisher` publica eventos.
- Testes com SQS real (LocalStack do compose de testes), nunca mockado fora de `test/unit/`.

### Critério de saída
Compose de testes do zero:
`docker compose -f docker-compose.test.yml down -v` → `up -d --wait` → `bun run migration:up` → `bun run test:schema` → `bun run test:unit` → `bun run test:integration` → `bun run test:concurrency` (C1–C8) → `bun run typecheck` → `bun run check:domain-purity`. Todos verdes; roadmap G4.1–G4.8 `[x]`.

## Próximo: G5 (não autorizado ainda)
Auth com Keycloak (client credentials, papéis `operator`/`provider`), conforme ADR-006 e `spec/05-auth.md`.
