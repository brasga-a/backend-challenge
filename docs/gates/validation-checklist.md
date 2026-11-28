# Validação — cobertura do enunciado (adaptado de `validate-context-from-research`)

Fonte de evidência: `README.md` (enunciado). Severidade: BLOCKER · MAJOR · MINOR · NOTE.
Rodar de novo no G7 contra o **código** (coluna "Implementado").

## Matriz de cobertura

| README | Requisito | Doc | Invariante | Teste | Implementado |
|---|---|---|---|---|---|
| §2 | IdP externo ou ponto de extensão documentado | ADR-006, spec/05 | — | auth 401/403 | ☐ |
| §3 | dup/out-of-order/simultâneo | ADR-001, ADR-004, design/01 | INV-I01, C01 | C1, C2, C7 | ☐ |
| §4 | Bun, TS estrito, NestJS, PG, SQS LocalStack, Compose, migrations reversíveis | ARCHITECTURE §2, spec/02 | — | G1 | ☐ |
| §4 | MikroORM + justificativa do Money e estratégia transacional | ADR-002, ADR-003 | — | — | ☐ |
| §5.1–5.9 | restrições invioláveis | AGENTS.md, invariantes | F01, I04, M01, F05, C02, C01, C03, schema | vários | ☐ |
| §6.0 | construtor privado + factories, rehydrate sem validação | spec/01 | — | unit | ☐ |
| §6.1 | Money | ADR-003, spec/01 | F01, F08 | unit Money | ☐ |
| §6.2 | Wallet | spec/01 | F02, F03, F13, F14, C01 | unit + C2 | ☐ |
| §6.3 | WagerTransaction, estados, OPENING interno, mesma key + payload diferente = conflito | ARCHITECTURE §7, spec/01, ADR-004 | S01–S04, I02 | unit | ☐ |
| §6.4 | Ledger imutável, ≤1 por wallet, LOSS/REJECTED sem lançamento | spec/02 | F04–F07 | schema | ☐ |
| §6.5 | Inbox/Outbox na mesma tx | design/01, ADR-005 | M03 | integração | ☐ |
| §7 | tabela de regras + 9 regras adicionais | ARCHITECTURE §8, spec/01 WagerPolicy | F07, F09–F11 | unit regras | ☐ |
| §7.1 | pending reference com backoff + limite + evento | ADR-009, ARCHITECTURE §9, design/01 | S05 | C7 + TTL | ☐ |
| §7.2 | taxonomia de failureCode | ADR-010, ARCHITECTURE §8.1 | S02 | — | ☐ |
| §8 | cenário 100/80/80, ≥3 instâncias | ADR-001, design/04 | C01–C03 | C2, C4 | ☐ |
| §9 | endpoints, idempotência, hash canônico, status HTTP distintos | spec/03, ADR-004, ADR-010 | I01–I03 | integração | ☐ |
| §9 | reconciliação sem correção silenciosa | design/01, design/03 | F12 | G6 | ☐ |
| §9 | health sem auth | spec/03, spec/05 | — | integração | ☐ |
| §10 | consumer: mesmo use case, inbox, ack pós-commit, erro negócio/transitório/permanente, limite, SIGTERM, redelivery | ADR-011, design/02 | I05, M04 | C5, retry/DLQ | ☐ |
| §11 | outbox atômica, múltiplos publishers, crash recovery, 4 eventos, envelope abstrato | ADR-005, spec/04, design/02 | M01, M02, M05, M06 | C5, C6, C8 | ☐ |
| §12 | logs JSON com IDs, sem dados sensíveis, métricas mínimas, health | design/03 | — | G6 | ☐ |
| §13 | unit, integração, concorrência 1–8, invariante final | design/04 | F12 | todos | ☐ |
| §14 (diferencial opcional) | load test com relatório | design/04 | — | test:load | ☐ |
| §14 | README com setup + ARCHITECTURE com trade-offs/limitações | ARCHITECTURE §16, G7 | — | — | ☐ |

## Achados da auditoria de documentação (G0)

| # | Sev. | Achado | Correção |
|---|---|---|---|
| 1 | MAJOR | WIN/LOSS com `referenceExternalTransactionId` apontando para BET ainda inexistente não tinha comportamento definido | Decidido: mesma regra das reversões → `PENDING_REFERENCE`. Registrado em ARCHITECTURE §8 (interpretação 6) |
| 2 | MINOR | ARCHITECTURE apontava `docs/specs/` (pasta renomeada) | link corrigido para `docs/` |
| 3 | NOTE | §8 cita "conflitos de lock" como métrica; com lock pessimista não há conflito otimista | coberto por `wallet_lock_wait_seconds` + `wallet_lock_timeouts_total`; explicar na apresentação |
| 4 | NOTE | ADR-007 é mais estrita que o texto literal de §7.4 | registrado como interpretação, defender na apresentação |

**Resultado G0: PASS_WITH_WARNINGS** (0 BLOCKER, 0 MAJOR em aberto após correção).
