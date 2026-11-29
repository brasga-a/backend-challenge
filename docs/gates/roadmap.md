# Roadmap — implementação passo a passo

> Detalha **como** percorrer os gates de [`README.md`](README.md). Não substitui nada:
> - **escopo autorizado agora** → [`handoff.md`](handoff.md) (só o arquiteto altera);
> - **critério de saída de cada gate** → [`README.md`](README.md);
> - **o que já foi feito e o que foi aprendido** → [`../../MEMORY.md`](../../MEMORY.md) (agentes atualizam).
>
> Em conflito, vale a ordem de autoridade de [`../README.md`](../README.md); este arquivo é nível "gates".
> Itens `Rxx` vêm de [`../reviews/2026-11-28-revisao-documentacao.md`](../reviews/2026-11-28-revisao-documentacao.md): resolver **antes** de fechar o gate indicado. Decisão de regra de negócio → arquiteto, não o agente.

**Prazo:** entrega dom 29/11 ~08:00 BRT · código congelado dom 03:00 BRT.
**Corte se apertar:** G5 e a parte de carga do G7 (documentar como limitação). G1–G4 não se cortam.

## Como usar

1. Leia o "Estado atual" do `MEMORY.md` e o `handoff.md`.
2. Pegue o **primeiro passo não marcado** do gate autorizado.
3. Ao terminar o passo: rode a evidência indicada, marque `[x]` aqui, registre no `MEMORY.md`, faça commit.
4. Um passo = um commit pequeno e verde. Não comece o gate seguinte sem o handoff autorizar.


## Triagem da revisão (2026-11-28, Claude)

Todos os 17 achados conferidos nas linhas citadas: **procedem**. Plano de correção em [`../reviews/2026-11-28-plano-correcao-docs.md`](../reviews/2026-11-28-plano-correcao-docs.md): decisões D1–D12 aprovadas pelo arquiteto; **F0 aplicado** (R01, R02); **F1 aplicado** (R03–R08, R15; docs); **F2 aplicado** (R09–R14; ADR-009, ADR-011 novas); F3 no G7.

| Item | Prioridade | Resumo verificado |
|---|---|---|
| R01 | antes de fechar G1 | ADR-008 Accepted; falta tirar `app` do compose de testes no `handoff.md` |
| R02 | antes de fechar G1 | sequência única de evidência (ver G1 passo 9) |
| R06 | **bloqueia G3** | `design/01` insere ledger (passo 5) antes da tx (passo 6); FK não deferrable → falha |
| R15 | **bloqueia G3** | wallet aberta com 0 fica na versão 1 sem lançamento → 1º lançamento é v2; helper "1..N" falha. C3 não prova ausência de lock global |
| R05 | **bloqueia G3** | `reject()` grava saldo na moeda da wallet; replay de `CURRENCY_MISMATCH` sairia na moeda da operação |
| R03 | **bloqueia G3** | passo 3 dá replay por key **ou** externalId; ARCHITECTURE exige 409 para externalId com outra key |
| R07 | G3 (migration 0002) | `reference_transaction_id` anulável; índice único aceita vários NULL |
| R04, R08 | G3 | tabela de resposta por estado; contrato `numeric→string→Money.fromStored` (spec cita `fromMinor`) |
| R09, R10, R11 | bloqueia G4 | inbox sem comparar hash/key; `WALLET_NOT_FOUND` ack vs rollback; falha parcial do batch |
| R13 | G4 (10 min) | atualizar spec/04 para a forma serializada do código G2 |
| R12 | baixa | lease vencido no worker → no pior caso conta tentativa extra |
| R14 | decisão do arquiteto | política de leitura por provider |
| R16, R17 | G7 | editoriais |

Fora da revisão:
- As seções *Risk/Suggest* não commitadas nas ADRs 001–007 **não são decisão**. Ex.: ADR-001 R4 sugere replay antes do lock, contrariando `design/01`. Não implementar sem aprovação.
- `OutboxPublisher` chama SQS com `FOR UPDATE SKIP LOCKED` aberto: usar `statement_timeout` próprio.

---

## G0 — Documentação ✅
- [x] ARCHITECTURE, ADRs 001–008, invariantes, spec, design, gates
- [x] Revisão externa registrada em `docs/reviews/`
- [x] Arquiteto triar R01–R17 — plano aprovado (D1–D12)
- [x] F0 do plano aplicado (antes do G1)
- [x] F1 do plano (antes do G3)
- [x] F2 do plano (antes do G4)
- [x] F3.1–F3.5 do plano
- [x] F3.6 (README do projeto, no G7)

## G1 — Infra e esqueleto ✅ (aguarda revisão do arquiteto)
Pré-requisitos: ~~R01~~ e ~~R02~~ resolvidos no `handoff.md` em 2026-11-28 (F0 do plano de correção).
Plano detalhado (arquivos, ordem, evidências): [`../plans/2026-11-28-plano-g1.md`](../plans/2026-11-28-plano-g1.md) — aprovado (E1–E7) em 2026-11-28 06:47 BRT.

1. [x] Dependências: `bun add` NestJS (core, common, platform-express), MikroORM (core, postgresql, migrations), `@aws-sdk/client-sqs`, `pino`, `nestjs-pino`, `prom-client`, `jose`, `zod`; dev: `typescript`, `@types/bun`. `tsconfig`: `"types": ["bun"]`. → `bun run typecheck`
2. [x] `docker-compose.yml` (dev): postgres 16, localstack (sqs), keycloak 26 (`start-dev --import-realm`, realm mínimo), app escalável; healthchecks + `depends_on: service_healthy`. → `docker compose up -d --wait`
3. [x] `docker-compose.test.yml` (ADR-008): `name: wagering-test`, só infra, portas/volumes próprios. → `docker compose -f docker-compose.test.yml up -d --wait`
4. [x] `infra/localstack/init-sqs.sh`: `wager-transactions.fifo`, `wager-transactions-dlq.fifo` (redrive `maxReceiveCount=5`), `wagering-events.fifo`. → `awslocal sqs list-queues`
5. [x] Bootstrap NestJS com Bun + `ConfigModule` com env validado por zod (falha rápida com env inválido).
6. [x] `HealthModule`: `/health/live` 200; `/health/ready` 200 com PG+SQS, 503 sem PG **ou** sem SQS (spec/03).
7. [x] MikroORM config + `Migration0001Initial` executando `migrations/sql/0001_initial.{up,down}.sql` (**não reescrever o SQL**). Scripts `migration:up` / `migration:down`.
8. [x] `test:schema` **só** contra o compose de testes (`wagering_test`:55432); aborta se `DATABASE_URL` apontar para outro banco; `psql` via `docker compose -f docker-compose.test.yml exec postgres`; env por `bun --env-file=.env.test` (fish/bash).
9. [x] **Evidência G1** (igual ao critério do `handoff.md`): compose de testes `up -d --wait` → `migration:up` → `test:schema` verde → `migration:down` (até zero) → `migration:up`; compose de dev `up -d --wait` → `/health/live` 200 → `/health/ready` 200 → parar PG → 503 → subir → 200; idem LocalStack.

## G2 — Domínio ✅
- [x] 153 testes unitários, `check:domain-purity`, `tsc` estrito (fechado; `src/**/domain/**`, `src/shared/**`, `test/unit/**` congelados)

## G3 — Persistência + HTTP
Pré-requisitos R03–R08 e R15 **decididos e documentados** no F1 (ADR-001/002/004/007, nova ADR-010, design/01, spec/02/03, design/04). Inclui criar a **migration 0002** (`result_balance_currency`, `ck_tx_reversal_resolved`) no passo 1.

0. [x] Migration 0002 conforme `spec/02-database.md` (+ casos em `schema-check.sql`). → `test:schema` verde, `down`/`up`
1. [x] EntitySchemas sobre tipos de linha + mappers `rehydrate`/`Money.fromStored` (Wallet, LedgerEntry, WagerTransaction, Inbox, Outbox). → teste de ida e volta com `"9999999999999999.99"`
2. [x] Repositórios com `em.fork()` por operação; `SELECT … FOR UPDATE` da wallet (ADR-001).
3. [x] `CreateWalletUseCase` + consultas (wallet, transação, ledger com cursor).
4. [x] `ProcessWagerTransactionUseCase` conforme `design/01-use-cases.md`, usando `settleWager()`; idempotência em 2 camadas (ADR-004), retry único após violação de unique em novo fork.
5. [x] Outbox gravada na **mesma** transação (sem publicar).
6. [x] Controllers + envelope de erro de `spec/03-api.md` (200/201/202/400/409/422/503).
7. [x] Helper `assertLedgerConsistent` validado (com e sem OPENING, wallet vazia — R15).
8. [x] Integração: atomicidade (falha antes do commit), 409, 422, 400, 503.
9. [x] **Evidência G3:** C1, C2, C3 verdes (C3 com sincronização explícita — R15), todos terminando em `assertLedgerConsistent`.

## G4 — Mensageria e falhas
Pré-requisitos R09–R13 **decididos e documentados** no F2: ADR-004 (inbox), ADR-011 (destino por falha/DLQ/shutdown), ADR-005 (publisher por entrada, lote 10), ADR-009 (lease/TTL), spec/04 (eventos v1).

1. [x] Consumer SQS chamando o **mesmo** use case; inbox na mesma tx; ack só pós-commit.
2. [x] Classificação de erro: negócio / transitório / permanente; limite de tentativas; DLQ.
3. [x] Shutdown gracioso (SIGTERM drena mensagens em voo).
4. [x] `OutboxPublisher` com `FOR UPDATE SKIP LOCKED` (ADR-005); `published_at` só por evento confirmado.
5. [x] `PendingReferenceWorker` com backoff, limite, TTL e evento.
6. [x] Fault injection (`FAULT_INJECT=crash_after_commit_before_ack` etc.).
7. [x] Integração: redelivery, retry/DLQ, publishers concorrentes, restart.
8. [x] **Evidência G4:** C4–C8 verdes + `assertLedgerConsistent`.

## G5 — Auth (cortável)
Pré-requisito R14 decidido no F2 (ADR-006: provider só lê as próprias transações, 404 para outras; wallet/ledger só `operator`). Se G5 for cortado: `AuthGuard` no-op atrás de `TokenVerifierPort` + desenho documentado no ARCHITECTURE (README §2).

1. [x] Realm Keycloak importado (Provider/Operator, client credentials — ADR-006).
2. [x] Guards JWT com `jose`; ownership de provider; health sem auth.
3. [x] **Evidência G5:** testes 401/403/200 de `spec/05-auth.md`; suíte G3/G4 verde com tokens reais.

## G6 — Observabilidade
1. [x] Logs JSON pino com IDs de correlação e redação de dados sensíveis.
2. [x] Métricas de `design/03-observability.md` em `/metrics`.
3. [x] Reconciliação sem correção silenciosa.
4. [x] **Evidência G6:** delta de `idempotent_replays_total = 49` após C1 (R15); divergência forjada → `consistent:false` + métrica, depois restaurar fixture.

## G7 — Entrega
1. [x] `bun run test:load` + `test/load/REPORT.md` (cortável).
2. [x] README do projeto: setup, comandos, credenciais de dev, 3 instâncias (mantendo o enunciado identificável — R16).
3. [x] ARCHITECTURE atualizado com mudanças e limitações reais; R17 editorial.
4. [x] `validation-checklist.md` sem BLOCKER/MAJOR; coluna "Implementado" preenchida.
5. [x] **Evidência G7:** `docker compose -f docker-compose.test.yml down -v && docker compose -f docker-compose.test.yml up -d --wait && bun run migration:up && bun run test` verde do zero (`bun run test`, não `bun test` puro: plano do G7 D13); `bun run smoke` com 3 réplicas.

## G8 — Endurecimento (revisões A, B e conformidade)
Plano: [`docs/plans/2026-11-28-plano-g8.md`](../plans/2026-11-28-plano-g8.md) (D1–D14). Decisões de negócio do arquiteto: ADR-014 (um resultado por BET) e ADR-006 § Dono da wallet.

1. [x] F1/F2: erro de conexão é transitório; `INVARIANT` só para classes determinísticas; `idle_in_transaction_session_timeout`, `query_timeout`, `keepAlive`; teto de saldo (`BALANCE_LIMIT_EXCEEDED`).
2. [x] F3/F4: consumer pausa com o banco fora; ordem do grupo depois de retry; heartbeat de visibilidade.
3. [x] F5: portão por wallet antes do pool; health com pool próprio.
4. [x] F6–F9: um resultado por BET; dono da wallet; primeira reversão vence no fluxo principal; 23505 no worker reexecuta (migration 0003).
5. [x] F10–F12: inbox por provider; `messageId` ASCII visível; logs do knex sem SQL; 503 com mensagem fixa; testes herméticos.
6. [x] F13: ADR-001/006/007/009/010/011 atualizadas, ADR-014 nova, ARCHITECTURE, spec/02, spec/04, design/01, design/03, guia do README.
7. [x] **Evidência G8:** do zero, `test:schema` + `bun run test` verdes; repros r1–r4 e r7 da revisão B mostram o comportamento corrigido (`docs/reviews/2026-11-28-evidencia-g8.md`).

## G9 — Vazão da outbox (ADR-012 passo 3) e verificação final

Pedido do arquiteto em 2026-11-28 21:52 BRT ("Sim e faça o opcional"), depois do merge do G8 (PR #8).

1. [x] **G9.1 Laços concorrentes:** `OutboxPublisher` com `lanes` (3 por instância), pool do publisher 4; teste unitário `outbox-lanes.test.ts` (falha na `main`).
2. [x] **G9.2 Verificação final do zero:** migrations 0001–0004, `test:schema`, `bun run test`, typecheck, purity, `test:load --scenario all`, `bun run smoke` com 3 réplicas e confronto README §5/§14 (`docs/reviews/2026-11-28-evidencia-g9.md`).
