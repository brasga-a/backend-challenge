# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 11:20 BRT por pedido escrito do arquiteto ("Atualize o handoff"), após o merge do G3 na `main` (PR #3).
> Atualizado em 2026-11-28 11:38 BRT por pedido escrito do arquiteto ("Aprovo do D1 a D12, pode alterar o handoff e implementar"): plano do G4 aprovado.
> Atualizado em 2026-11-28 14:34 BRT por pedido escrito do arquiteto ("aprovo e pode editar o handoff"), após o merge do G4 na `main` (PR #4): plano do G5 aprovado.
> Atualizado em 2026-11-28 15:28 BRT por pedido escrito do arquiteto ("Aprovo, pode alterar o handoff e implementar"), após o merge do G5 na `main` (PR #5, `4b7d53f`): plano do G6 aprovado.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit` (210 testes após o reforço por mutation testing), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| G3 persistência + HTTP | ✅ fechado — merge na `main` (PR #3); evidência em `docs/reviews/2026-11-28-evidencia-g3.md` |
| G4 mensageria e falhas | ✅ fechado — merge na `main` (PR #4, `674d3bd`); evidência em `docs/reviews/2026-11-28-evidencia-g4.md` |
| G5 auth | ✅ fechado — merge na `main` (PR #5, `4b7d53f`); evidência em `docs/reviews/2026-11-28-evidencia-g5.md` |
| **G6 observabilidade + reconciliação** | 🔨 **autorizado agora** (branch `g6-observability`) |

## G6 — Observabilidade e reconciliação (autorizado)

Passo a passo: `roadmap.md` § G6 (G6.1–G6.4). Decisões já tomadas: `design/03-observability.md` (lista única de métricas, campos de log, redação), `design/01` § ReconcileWalletUseCase, `spec/03`, ADR-001 R2 (lock wait/hold), ADR-005 (gauges em intervalo próprio). Plano aprovado: [`docs/plans/2026-11-28-plano-g6.md`](../plans/2026-11-28-plano-g6.md) (D1–D14 na recomendação).

### Fazer
- Logs pino JSON com contexto por `AsyncLocalStorage` (`correlationId`, `messageId`, `transactionId`, `walletId`, `providerId`, `instanceId`) e `redact` (D1–D4); `correlationId` da fila = `messageId` (`design/03`); linha `wager.decided`.
- Métricas de `design/03` em `GET /metrics` com `Registry` próprio, ganchos do G4 ligados, tempo de lock por `MonotonicClock` (D5–D9, D12).
- Gauges da outbox e das pendências em `MetricsSampler` de 5 s (D10).
- `POST /wallets/:walletId/reconciliation` (`operator`) em `REPEATABLE READ READ ONLY`, sem corrigir nada; divergência → log `error` + `reconciliation_mismatch_total` + `consistent:false` (D13, D14).

### Pode tocar
- `src/infrastructure/` (log, contexto, workers), `src/modules/observability/` (novo `metrics/`), `src/http/`, `main.ts`, `app.module.ts`, controllers.
- `src/application/ports.ts` (porta `MonotonicClock`, runner de snapshot, repositório de reconciliação), use cases da `application/` (só ganchos de observação e os arquivos novos), `src/database/transaction-runner.ts`, `src/modules/*/infrastructure/`, `src/modules/wallet/` fora de `domain/`.
- `config/env.schema.ts`, `.env.test`, `.env.example`, `package.json` (remover `nestjs-pino`).
- `test/support/`, testes novos, asserções de métrica em C1 e C5.
- `design/03`, `spec/03` e `ARCHITECTURE` §13/§14/§16 para registrar D6, D9, D11, D13, D14.

### Não fazer ainda
README final e teste de carga (G7), índice novo da outbox (ADR-005 R7), Prometheus/Grafana no compose, OpenTelemetry, gauge de profundidade da DLQ, `/metrics` em instância sem HTTP.

### Não tocar
`src/**/domain/**`, `src/shared/**`, os arquivos existentes de `test/unit/**` e as migrations. Mudança exige aprovação do arquiteto.

### Regras específicas do G6
- Nenhum token, header `Authorization`, corpo de request/mensagem ou valor monetário em log.
- Nenhum `walletId`/`transactionId` em label de métrica.
- Todo teste de integração e concorrência que cria wallet termina em `assertLedgerConsistent` (inclusive depois de restaurar a divergência forjada).

### Critério de saída
Compose de testes do zero:
`docker compose -f docker-compose.test.yml down -v` → `up -d --wait` → `bun run migration:up` → `bun run test:schema` → `bun run test:unit` → `bun run test:integration` → `bun run test:concurrency` (C1–C8, C1 com delta `idempotent_replays_total = 49`) → `bun run typecheck` → `bun run typecheck:tests` → `bun run check:domain-purity`. Todos verdes; roadmap G6.1–G6.4 `[x]`.

## Próximo: G7 (não autorizado ainda)
Entrega: README do projeto, ARCHITECTURE final, teste de carga com relatório.
