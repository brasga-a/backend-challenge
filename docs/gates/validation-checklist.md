# Validação — cobertura do enunciado (adaptado de `validate-context-from-research`)

Fonte de evidência: `README.md` (enunciado). Severidade: BLOCKER · MAJOR · MINOR · NOTE.
Rodado de novo no G7 contra o **código** (coluna "Implementado", 2026-11-28): arquivo de código + teste que prova.

## Matriz de cobertura

| README | Requisito | Doc | Invariante | Teste | Implementado |
|---|---|---|---|---|---|
| §2 | IdP externo ou ponto de extensão documentado | ADR-006, spec/05 | — | auth 401/403 | ✅ `modules/auth/` (`AuthGuard` global, `KeycloakTokenVerifier`, `jose`); `auth.test.ts`, `token-verifier.test.ts`, `keycloak-realm.test.ts` |
| §3 | dup/out-of-order/simultâneo | ADR-001, ADR-004, design/01 | INV-I01, C01 | C1, C2, C7 | ✅ lock + 2 camadas de idempotência + `PENDING_REFERENCE`; `c1-same-bet`, `c2-insufficient-funds`, `c7-reference-later`, `consumer-inbox` |
| §4 | Bun, TS estrito, NestJS, PG, SQS LocalStack, Compose, migrations reversíveis | ARCHITECTURE §2, spec/02 | — | G1 | ✅ `tsconfig` estrito, `docker-compose*.yml`, `migrations/` 0001+0002 com `down()`; `test:schema`, `migrate-effective-db.test.ts` |
| §4 | MikroORM + justificativa do Money e estratégia transacional | ADR-002, ADR-003 | — | — | ✅ `database/`, mappers `Money.fromStored`; ARCHITECTURE §2/§4; `mappers-roundtrip.test.ts` |
| §5.1–5.9 | restrições invioláveis | AGENTS.md, invariantes | F01, I04, M01, F05, C02, C01, C03, schema | vários | ✅ `Money` em bigint, inbox/tx no banco, outbox só pelo publisher, trigger append-only, `FOR UPDATE` por wallet, CHECKs/UNIQUEs; `schema-check.sql`, `c3-no-global-lock`, `c4-three-instances` |
| §6.0 | construtor privado + factories, rehydrate sem validação | spec/01 | — | unit | ✅ construtor `private` + `create`/`rehydrate` em todo `domain/`; `wallet.test.ts`, `wager-transaction.test.ts`, `mappers.test.ts` |
| §6.1 | Money | ADR-003, spec/01 | F01, F08 | unit Money | ✅ `shared/money.ts`; `money.test.ts` |
| §6.2 | Wallet | spec/01 | F02, F03, F13, F14, C01 | unit + C2 | ✅ `wallet/domain/wallet.ts`, CHECK `balance_amount >= 0`, `uq_wallet_player_currency`; `wallet.test.ts`, `c2`, `create-wallet.test.ts` |
| §6.3 | WagerTransaction, estados, OPENING interno, mesma key + payload diferente = conflito | ARCHITECTURE §7, spec/01, ADR-004 | S01–S04, I02 | unit | ✅ `wagering/domain/wager-transaction.ts`, `ck_tx_opening_internal`; `wager-transaction.test.ts`, `classify-idempotency.test.ts`, `api.test.ts` (OPENING → 400) |
| §6.4 | Ledger imutável, ≤1 por wallet, LOSS/REJECTED sem lançamento | spec/02 | F04–F07 | schema | ✅ `wallet/domain/ledger-entry.ts`, `trg_ledger_append_only`, `uq_ledger_wallet_tx`, `ck_ledger_arithmetic`; `schema-check.sql`, `wager-rules.test.ts` |
| §6.5 | Inbox/Outbox na mesma tx | design/01, ADR-005 | M03 | integração | ✅ inbox/outbox no mesmo `runner.financial`; `process-wager.test.ts` (atomicidade), `consumer-inbox.test.ts` |
| §7 | tabela de regras + 9 regras adicionais | ARCHITECTURE §8, spec/01 WagerPolicy | F07, F09–F11 | unit regras | ✅ `wager-policy.ts`, `wager-settlement.ts`; `wager-rules.test.ts` (5 kinds + 9 regras), `process-wager.test.ts` |
| §7.1 | pending reference com backoff + limite + evento | ADR-009, ARCHITECTURE §9, design/01 | S05 | C7 + TTL | ✅ `resolve-pending-reference.use-case.ts`, `pending-reference.worker.ts`; `pending-worker.test.ts`, `pending-lease.test.ts`, `c7-reference-later` |
| §7.2 | taxonomia de failureCode | ADR-010, ARCHITECTURE §8.1 | S02 | — | ✅ `failure-code.ts`, `http/error-envelope.ts`; `http-result.test.ts`, `api.test.ts` |
| §8 | cenário 100/80/80, ≥3 instâncias | ADR-001, design/04 | C01–C03 | C2, C4 | ✅ `c2-insufficient-funds` (100/80/80), `c4-three-instances`; carga: cenário hot wallet sem lost update (`test/load/REPORT.md`) |
| §9 | endpoints, idempotência, hash canônico, status HTTP distintos | spec/03, ADR-004, ADR-010 | I01–I03 | integração | ✅ controllers de `wallet/http` e `wagering/http`; `api.test.ts`, `canonical-hash.test.ts`, `process-wager.test.ts` |
| §9 | reconciliação sem correção silenciosa | design/01, design/03 | F12 | G6 | ✅ `reconcile-wallet.use-case.ts`; `reconciliation.test.ts` (divergência forjada → `consistent:false`, saldo não corrigido) |
| §9 | health sem auth | spec/03, spec/05 | — | integração | ✅ `observability/health/`; `health.test.ts`, `health-timeout.test.ts`, `auth.test.ts` |
| §10 | consumer: mesmo use case, inbox, ack pós-commit, erro negócio/transitório/permanente, limite, SIGTERM, redelivery | ADR-011, design/02 | I05, M04 | C5, retry/DLQ | ✅ `sqs-wager.consumer.ts`, `consumer-outcome.ts`; `consumer-errors.test.ts`, `consumer-inbox.test.ts`, `shutdown.test.ts`, `c5-crash-before-ack` |
| §11 | outbox atômica, múltiplos publishers, crash recovery, 4 eventos, envelope abstrato | ADR-005, spec/04, design/02 | M01, M02, M05, M06 | C5, C6, C8 | ✅ `outbox.publisher.ts`, `messaging/domain/events/`; `outbox-publisher.test.ts`, `messaging-flows.test.ts`, `c6-two-publishers`, `c8-restart` |
| §12 | logs JSON com IDs, sem dados sensíveis, métricas mínimas, health | design/03 | — | G6 | ✅ `infrastructure/log.ts`, `observability/metrics/`; `logging.test.ts`, `metrics-http.test.ts`, `metrics-messaging.test.ts`, `log-redaction.test.ts` |
| §13 | unit, integração, concorrência 1–8, invariante final | design/04 | F12 | todos | ✅ `test/unit` (33 arquivos), `test/integration` (26), `test/concurrency` C1–C8; todos com `assertLedgerConsistent`; `bun run test` |
| §14 (diferencial opcional) | load test com relatório | design/04 | — | test:load | ✅ `bun run test:load` (`test/load/`), `test/load/REPORT.md` |
| §14 | README com setup + ARCHITECTURE com trade-offs/limitações | ARCHITECTURE §16, G7 | — | — | ✅ guia no topo do `README.md` (enunciado intacto embaixo), `ARCHITECTURE.md` §16, `bun run smoke` |

## Achados da auditoria de documentação (G0)

| # | Sev. | Achado | Correção |
|---|---|---|---|
| 1 | MAJOR | WIN/LOSS com `referenceExternalTransactionId` apontando para BET ainda inexistente não tinha comportamento definido | Decidido: mesma regra das reversões → `PENDING_REFERENCE`. Registrado em ARCHITECTURE §8 (interpretação 6) |
| 2 | MINOR | ARCHITECTURE apontava `docs/specs/` (pasta renomeada) | link corrigido para `docs/` |
| 3 | NOTE | §8 cita "conflitos de lock" como métrica; com lock pessimista não há conflito otimista | coberto por `wallet_lock_wait_seconds` + `wallet_lock_timeouts_total`; explicar na apresentação |
| 4 | NOTE | ADR-007 é mais estrita que o texto literal de §7.4 | registrado como interpretação, defender na apresentação |

**Resultado G0: PASS_WITH_WARNINGS** (0 BLOCKER, 0 MAJOR em aberto após correção).

## Resultado G7 (auditoria contra o código, 2026-11-28)

Cada linha da matriz foi conferida no código e no teste citado. Nenhum requisito do enunciado ficou sem implementação.

| # | Sev. | Achado | Tratamento |
|---|---|---|---|
| G7-1 | MINOR | Outbox publica ≈ 40 eventos/s por instância; sob carga o lag chega a minutos (README §11 cumprido: nada perdido, nada antes do commit) | limitação no ARCHITECTURE §16; [ADR-012](../adrs/ADR-012-outbox-throughput.md) *Proposed* |
| G7-2 | NOTE | Hot wallet a ≈ 124 ops/s, lock wait p99 ≤ 0,5 s (acima do gatilho de 100 ms da ADR-001), 0 timeouts | limitação; [ADR-013](../adrs/ADR-013-hot-wallet.md) *Proposed* |
| G7-3 | NOTE | `bun test` puro (texto antigo do G7) não carrega o preload nem o timeout | evidência trocada por `bun run test` (plano do G7, D13); `design/04` e gates ajustados |
| G7-4 | NOTE | Carga só por HTTP e em laço fechado | registrado no REPORT e no ARCHITECTURE §16 |

**Resultado G7: PASS_WITH_WARNINGS** (0 BLOCKER, 0 MAJOR).
