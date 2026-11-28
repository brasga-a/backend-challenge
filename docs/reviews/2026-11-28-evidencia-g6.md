# Evidência do G6 (observabilidade e reconciliação)

> 2026-11-28, Claude, branch `g6-observability`. Plano aprovado: [`docs/plans/2026-11-28-plano-g6.md`](../plans/2026-11-28-plano-g6.md) (D1–D14). Escopo: `handoff.md` § G6.

## Execução do zero (critério de saída)

Rodado no container da nuvem (Bun 1.4.4, Docker), às 18:52 UTC (15:52 BRT):

| Comando | Resultado |
|---|---|
| `docker compose -f docker-compose.test.yml down -v` | volumes e rede removidos |
| `docker compose -f docker-compose.test.yml up -d --wait` | postgres, localstack e keycloak `Healthy` |
| `bun run migration:up` | 0001 + 0002 executadas, nenhuma pendente (o G6 não tem migration) |
| `bun run test:schema` | `SCHEMA CHECK: ALL PASSED` |
| `bun run test:unit` | **416 pass**, 0 fail (31 arquivos; eram 382 no G5) |
| `bun run test:integration` | **142 pass**, 0 fail (26 arquivos, 158 s; eram 121 no G5) |
| `bun run test:concurrency` | **9 pass**, 0 fail (C1–C8, 35 s; C1 com o delta de métrica, C5 com `inbox_duplicates_total`) |
| `bun run typecheck` / `typecheck:tests` | OK |
| `bun run check:domain-purity` | OK (17 arquivos) |

Na primeira rodada do zero, 2 testes do `boot-flags` (G4) falharam porque a lista de workers iniciados agora inclui o `metrics-sampler` (D10). A expectativa foi atualizada (commit `test(g6): boot-flags com o sampler de gauges`) e a sequência inteira foi rodada de novo do zero, com o resultado acima.

`src/**/domain/**`, `src/shared/**`, as migrations e os arquivos antigos de `test/unit/` estão intocados: `git diff --name-only 4b7d53f -- src/shared src/modules/*/domain test/unit migrations` lista só os 7 arquivos novos de `test/unit/`.

## Evidência pedida pelo roadmap (G6.4)

| Item | Onde | Resultado |
|---|---|---|
| Delta de `idempotent_replays_total = 49` após C1 | `test/concurrency/c1-same-bet.test.ts` (`/metrics` antes e depois dos 50 pedidos) | ✅ delta 49 em `{source="http"}`; `wager_transactions_total{kind="BET",status="PROCESSED",source="http"}` delta 1 (D5) |
| Divergência forjada → `consistent:false` + métrica, depois restaurar | `test/integration/reconciliation.test.ts` | ✅ `UPDATE wallets … + 1.00` (ledger intocado) → 200, `difference` `1.00`, `consistent:false`, `chainConsistent:true`, `reconciliation_mismatch_total` +1, linha `reconciliation.mismatch` em `error` sem valores, **saldo continua 76.00** (não corrigiu); depois `- 1.00`, reconciliação volta a `consistent:true` e `assertLedgerConsistent` passa |

## O que cada teste novo prova

| Arquivo | Prova |
|---|---|
| `test/unit/log-redaction.test.ts` | linha JSON com `level` em texto, `msg`, `time` ISO, `pid`, `instanceId`; `authorization`, `token`, `money`, `amount`, `balance`, `body`, `payload` (e um nível abaixo) saem `[REDACTED]`; contexto do ALS não vaza entre unidades concorrentes; `InvalidMoneyError` sai sem o valor (D2, D3) |
| `test/unit/wager-metrics.test.ts` | exatamente as 18 métricas de `design/03`, com tipo e labels da tabela; cada método incrementa a série certa; registry por instância |
| `test/unit/instrumented-wager-processor.test.ts` | decorador da borda: duração, `code` da ADR-010 por erro, replay só em `idempotent_replays_total` (D5, D8) |
| `test/unit/lock-timing.test.ts` | espera e tempo segurado do lock; wallet inexistente e lock com timeout não medem (D7) |
| `test/unit/reconcile-wallet.test.ts` | consistente com OPENING, vazia e aberta com 0 (R15); sinal de `difference` (D13); soma certa com cadeia quebrada; buraco de versão; agregado fora da faixa → `null` + `reason` (D14); use case nunca escreve |
| `test/unit/metrics-parser.test.ts`, `env-schema-g6.test.ts` | helper de leitura do `/metrics`; `INSTANCE_ID` opcional (D4) |
| `test/integration/logging.test.ts` | toda linha da app é JSON do pino; `correlationId` do header em todas as linhas do request; `wager.decided` com ids; **nenhum token, `Bearer` ou valor monetário** no stdout/stderr; pela fila, `correlationId` = `messageId` |
| `test/integration/metrics-http.test.ts` | `/metrics` aberto; BET nova, replay e conflito cada um no seu counter; REJECTED; wallet inexistente; lock segurado → 503 + `wallet_lock_timeouts_total`; lock wait/hold medidos |
| `test/integration/metrics-messaging.test.ts` | DLQ explícita, retry por lock, `inbox_duplicates_total` + `idempotent_replays_total{source="sqs"}` (D6), wallet inexistente pela fila, gauge de pendências e `source="worker"`, fila de eventos apagada → `outbox_publish_failures_total` e gauges da outbox > 0, instância sem os papéis não amostra |
| `test/integration/reconciliation.test.ts` | 20 operações mistas consistentes; wallet vazia; divergência forjada (acima); cadeia quebrada numa transação com rollback; 404/400/403/401 |

## Amostra real (app no host contra o compose de testes)

`POST /wallets/:id/reconciliation` depois de uma BET:

```json
{"walletId":"01a22384-0e71-77d3-8717-186a9be9c2f2","storedBalance":{"amount":"75.00","currency":"BRL"},"calculatedBalance":{"amount":"75.00","currency":"BRL"},"difference":{"amount":"0.00","currency":"BRL"},"consistent":true,"chainConsistent":true,"checkedEntries":2}
```

Trecho do `GET /metrics`:

```
wager_transactions_total{source="http",kind="BET",status="PROCESSED"} 1
wallet_lock_wait_seconds_count 1
wallet_lock_hold_seconds_count 1
wager_processing_duration_seconds_count{source="http",status="PROCESSED"} 1
outbox_lag_seconds 0
outbox_pending_messages 0
pending_reference_transactions 0
reconciliation_mismatch_total 0
```

Linha `wager.decided` (sem valores; o token do request não aparece em nenhuma das 167 linhas do log):

```json
{"level":"info","time":"2026-11-28T18:56:26.825Z","pid":14890,"instanceId":"vm-14890","correlationId":"demo-g6","providerId":"provider-a","transactionId":"01a22384-0e9c-7505-aac4-006d8c6ad596","walletId":"01a22384-0e71-77d3-8717-186a9be9c2f2","source":"http","kind":"BET","status":"PROCESSED","failureCode":null,"replay":false,"durationMs":45,"msg":"wager.decided"}
```

## Desvios do plano

- **Porta da reconciliação:** `ReconciliationReader` próprio (em `application/ports.ts`) no lugar de `TransactionRunner.snapshot`. O teste `process-wager.test.ts` monta um `TransactionRunner` à mão; um método novo na interface exigiria mexer nele. O comportamento é o do plano (`REPEATABLE READ READ ONLY`, `statement_timeout 5s`).
- **`wallet_not_found_total{source="sqs"}`** conta na borda (`InstrumentedWagerProcessor`), não no `ACK_WALLET_NOT_FOUND` do consumer como o passo 3 dizia: a borda já vê o `WalletNotFoundError`, e contar nos dois lugares dobraria a série.
- **Teste de "gauges voltam a 0"** não entrou: a outbox do banco de teste é compartilhada entre arquivos e pode ter pendências de outros testes; o teste confere `> 0` com a fila apagada.
