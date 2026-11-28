# Gates

Cada gate só fecha com **evidência** (comando verde, saída anexada no PR/commit), não com "feature pronta".
Um gate não começa antes do anterior fechar, salvo indicação. Fatia autorizada agora: [`handoff.md`](handoff.md).
Passo a passo de cada gate: [`roadmap.md`](roadmap.md). Progresso dos agentes: [`../../MEMORY.md`](../../MEMORY.md).

**Prazo:** e-mail enviado qui 26/11 08:02 BRT, 3 dias → **dom 29/11 ~08:00 BRT**.
Meta interna: código congelado **dom 03:00**; entrega até **dom 07:00**.

| Gate | Escopo | Timebox | Janela sugerida |
|---|---|---|---|
| G0 | Documentação e decisões | 1 h | sáb 00:30–01:30 |
| G1 | Infra + esqueleto | 2 h | sáb 09:00–11:00 |
| G2 | Domínio + unit tests | 2,5 h | sáb 11:00–13:30 |
| G3 | Persistência + HTTP + concorrência básica | 4 h | sáb 14:00–18:00 |
| G4 | SQS + inbox + outbox + pending worker + falhas | 4 h | sáb 18:00–22:00 |
| G5 | Autenticação Keycloak | 1,5 h | sáb 22:00–23:30 |
| G6 | Observabilidade + reconciliação | 1,5 h | sáb 23:30–01:00 |
| G7 | Carga + docs finais + validação | 2 h | dom 01:00–03:00 |

Prioridade se o tempo apertar: G5 e a parte de carga do G7 são cortáveis (documentar como limitação). **G1–G4 não são.**

---

## G0 — Documentação ✅ (estado atual: `handoff.md`)
- [x] `ARCHITECTURE.md`, `docs/` (adrs, spec, design, invariantes, gates) revisados pelo arquiteto
- [x] nenhum item OPEN que bloqueie G1–G4
- [x] `AGENTS.md`/`CLAUDE.md` na raiz

## G1 — Infra e esqueleto ✅ (evidência: Log do `MEMORY.md`, PR #2)
- [x] `docker compose up -d --wait` sobe postgres, localstack (3 filas + redrive), keycloak, app
- [x] `bun install`, `tsconfig` com `strict: true`, `noUncheckedIndexedAccess: true`
- [x] NestJS bootando com Bun; `/health/live` 200; `/health/ready` 200 com deps e 503 sem postgres
- [x] MikroORM configurado; `bun run migration:up` e `migration:down` (até zero) funcionam
- [x] migrations = `spec/02-database.md` completo
- **Evidência:** testes de schema de `spec/02-database.md` verdes

## G2 — Domínio ✅
- [x] `Money`, `Wallet`, `WalletLedgerEntry`, `WagerTransaction`, `WagerPolicy`, `InboxMessage`, `OutboxMessage`, eventos
- [x] nenhum import de `@nestjs`, `@mikro-orm`, `pg`, `@aws-sdk` em `domain/` (checagem por script/grep)
- [x] hash canônico
- **Evidência:** `bun run test:unit` verde cobrindo todos os itens de "Unidade" do README §13 e INV-F01..F14, INV-S01, INV-S03

## G3 — Persistência + HTTP ✅ ([evidência](../reviews/2026-11-28-evidencia-g3.md))
- [x] repositórios + mappers `rehydrate`
- [x] `CreateWalletUseCase`, `ProcessWagerTransactionUseCase`, consultas, ledger com cursor
- [x] mapeamento HTTP de `spec/03-api.md` com envelope de erro
- **Evidência:** integração (atomicidade, 409/422/400/503) + **C1, C2, C3** verdes + `assertLedgerConsistent`

## G4 — Mensageria e falhas ✅ ([evidência](../reviews/2026-11-28-evidencia-g4.md))
- [x] consumer, inbox, classificação de erro, DLQ, shutdown gracioso
- [x] OutboxPublisher, PendingReferenceWorker
- [x] fault injection
- **Evidência:** integração (inbox/redelivery, retry/DLQ, publishers concorrentes, restart) + **C4–C8** verdes

## G5 — Auth ✅ ([evidência](../reviews/2026-11-28-evidencia-g5.md))
- [x] realm importado, guards, ownership de provider
- **Evidência:** testes 401/403/200 de `spec/05-auth.md`; suíte G3/G4 continua verde com tokens reais

## G6 — Observabilidade ✅ ([evidência](../reviews/2026-11-28-evidencia-g6.md))
- [x] logs com contexto e redação, métricas de `design/03-observability.md`, reconciliação
- **Evidência:** teste que lê `/metrics` após C1 e vê `idempotent_replays_total = 49`; teste de reconciliação com divergência forjada (via superuser) → `consistent:false` + métrica

## G7 — Entrega ✅ ([evidência](../reviews/2026-11-28-evidencia-g7.md))
- [x] `bun run test:load` + `test/load/REPORT.md`
- [x] `README.md` do projeto: setup, comandos, credenciais de dev, como rodar 3 instâncias
- [x] `ARCHITECTURE.md` atualizado com o que mudou na implementação e limitações reais
- [x] auditoria: [`validation-checklist.md`](validation-checklist.md) sem item BLOCKER/MAJOR
- **Evidência:** compose de testes `down -v` → `up -d --wait` → `migration:up` → `test:schema` → `bun run test` verde do zero (ADR-008; `bun test` puro não carrega o preload nem o timeout, plano do G7 D13); `bun run smoke` com `docker compose up -d --wait --scale app=3`
