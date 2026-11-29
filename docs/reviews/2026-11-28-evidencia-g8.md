# Evidência do G8 (endurecimento depois das três revisões)

> 2026-11-28 (≈ 20:30–21:15 BRT), branch `g8-hardening` (de `main` em `c620567`). Plano: [`docs/plans/2026-11-28-plano-g8.md`](../plans/2026-11-28-plano-g8.md), D1–D14 na recomendação por pedido do arquiteto. Ambiente: container de nuvem do Claude Code (Bun 1.4.4, `dockerd` local), com `env -u BUN_OPTIONS` (o shell do container exporta `BUN_OPTIONS=--smol`).

## 1. Suíte do zero

| Comando | Resultado |
|---|---|
| `docker compose -f docker-compose.test.yml down -v` | ok |
| `docker compose -f docker-compose.test.yml up -d --wait` | postgres, localstack, keycloak healthy |
| `bun run migration:up` | `Migration0001Initial`, `Migration0002ResultBalanceCurrency`, `Migration0003SingleSettlementWalletOwner` |
| `bun run test:schema` | `SCHEMA CHECK: ALL PASSED` (casos novos da 0003) |
| `bun run test` | **626 pass, 0 fail**, 74 arquivos, 240 s (era 582 no G7) |
| `bun run typecheck` · `typecheck:tests` | ok |
| `bun run check:domain-purity` | `domain purity: OK (17 files)` |
| `bun run migration:down` → `migration:up` | as três migrations descem e sobem |

## 2. Testes novos: falham na `main`, passam no G8

Cada arquivo abaixo foi rodado com o `src/` (e as migrations) da `main` (`git stash push src/`) antes da correção.

| Teste | Na `main` | No G8 | Achado |
|---|---|---|---|
| `test/unit/persistence-error.test.ts` (40P01, 40001, 25P02, 58030, código desconhecido, ECONNRESET/ETIMEDOUT/EPIPE) | 9 fail | pass | B-G1, B-B2, D-01 |
| `test/unit/wager-rules.test.ts` "teto do saldo" | fail | pass | A-B1 |
| `test/integration/chaos-connection.test.ts` RST depois do `FOR UPDATE` | grava `FAILED` | 503, nada gravado, reenvio 201 | B-G1 |
| `test/integration/chaos-connection.test.ts` partição depois do `FOR UPDATE` | preso até o timeout do teste (40 s) | lock solto em < 6 s, 503 em ~12 s | B-G2 |
| `test/integration/chaos-consumer.test.ts` banco fora 25 s, teto de backoff 2 s | 3 de 3 na DLQ | 0 na DLQ, 3 processadas | B-G3, A-M4 |
| `test/integration/chaos-consumer.test.ts` BET1/BET2 do mesmo grupo | BET1 `REJECTED` | BET1 `PROCESSED`, BET2 `INSUFFICIENT_FUNDS` | A-M1 |
| `test/unit/consumer-heartbeat.test.ts` (heartbeat, adiamento do grupo, pausa por probe) | não existia o comportamento | pass | A-M5, B-M3 |
| `test/integration/chaos-pool.test.ts` 20 requests numa wallet travada | wallet fria 5× 503 | wallet fria 5× 201, `/health/ready` 200 | B-M1 |
| `test/unit/keyed-gate.test.ts` | — | pass | B-M1 |
| `test/integration/g8-rules.test.ts` (7 casos) | 7 fail | pass | B-M2, D-02, A-M6, A-M2 |
| `test/unit/pending-unique-retry.test.ts` | — | pass | D-04 |
| `test/integration/consumer-inbox.test.ts` mesmo `messageId` de dois providers | provider-b não processado | os dois processados | A-M3 |
| `test/unit/wager-message.test.ts` `messageId` com espaço | aceito | `VALIDATION_ERROR` | A-B2 |

## 3. Repros da revisão B, rodados de novo

Mesmos scripts de `revisao-b/…/repro/`, sem mudança, contra o G8:

```
[raw rst] TransientError sqlState=undefined cause.code=ECONNRESET → TRANSIENT → HTTP 503       (era INVARIANT → 500)
[rst] exceção: TransientError (TRANSIENT) → HTTP 503 TRANSIENT_UNAVAILABLE                        (era FAILED gravado)
[rst] linhas no banco: [{"kind":"OPENING",...}]                                                  (sem BET FAILED)
[r2] servidor depois de 8 s: []                                                                  (era idle in transaction)
[r2] outra instância conseguiu o lock                                                            (era lock timeout)
[r2] erro: TransientError: falha transitória do banco (8.0 s)                                    (era AINDA PRESO depois de 60 s)
[r4] /health/ready durante a disputa: 200 {"status":"ok",...}                                    (era 503)
[r4] wallet FRIA (sem disputa): 201 201 201 201 201                                              (era 503 ×5)
[r7] BET 10 → REFUND → WIN 50: ... WIN 422/ALREADY_REVERSED; saldo final 100.00                  (era 150.00)
[r7] BET 10 → LOSS → WIN 50: ... WIN 422/REFERENCE_ALREADY_SETTLED; saldo final 90.00           (era 140.00)
[r7] BET 10 → WIN 50 → WIN 50: ... WIN 422/REFERENCE_ALREADY_SETTLED; saldo final 140.00        (era 190.00)
[r3] banco fora 90 s: t+10…t+90 s  fila: visíveis=5 em voo=0  DLQ=0                            (consumer pausado no probe)
[r3] RESULTADO: 5 apostas enviadas; 5 processadas; 0 na DLQ                                      (era 5 de 5 na DLQ)
[r3] consumer.retry_scheduled=1; consumer.dead_lettered=0
```

No r2, o proxy da revisão deixa passar o FIN do servidor (que encerrou a sessão pelo `idle_in_transaction_session_timeout`), por isso o cliente termina em 8 s; o proxy dos testes (`test/support/fault-proxy.ts`) segura também o FIN e mostra o limite do `query_timeout` (~12 s).

## 4. REFUND/ROLLBACK depois de WIN (ADR-007 R1 promovido)

Pedido do arquiteto depois da primeira entrega ("rejeitar qualquer liquidação depois da primeira na mesma BET"). Commit `a8841d9`.

| Teste | Antes | Depois |
|---|---|---|
| `g8-rules.test.ts` BET → WIN → REFUND, BET → WIN → ROLLBACK(BET), BET → LOSS → REFUND | 3 fail (reversão aceita) | `REFERENCE_ALREADY_SETTLED`, saldo intacto |
| `g8-rules.test.ts` BET → WIN → ROLLBACK(WIN) → REFUND | — | REFUND aceito, saldo 100.00 |
| `g8-rules.test.ts` WIN e REFUND em paralelo em duas instâncias | dependia da ordem | só um aplicado |
| `wager-rules.test.ts` "BET com resultado não volta" | 1 fail | pass |

`bun run test` depois da mudança: **634 pass, 0 fail**, 74 arquivos, 243 s.

## 5. Carga (`bun run test:load --scenario all`, depois da mudança acima)

| | A. 3 instâncias, 100 wallets | B. hot wallet | C. 1 instância |
|---|---|---|---|
| throughput (G7) | 320,0 ops/s (355,4) | 128,5 ops/s (124,0) | 269,9 ops/s (258,0) |
| latência p99 | 288 ms | 364 ms | 274 ms |
| 5xx + rede | 0,00 % | 0,00 % | 0,00 % |
| lock timeouts | 0 | 0 | 0 |
| validação | ledger ok, 100/100, 0 × 409 | ledger ok, 1/1, 0 × 409 | ledger ok, 100/100, 0 × 409 |
| drenagem da outbox | 36 494 em 311 s | 7 777 em 61 s | não drenou em 900 s (37 ev/s) |

As três rodadas são válidas. O portão por wallet não piorou a hot wallet (B subiu de 124 para 128,5). A queda de A (355 → 320) está dentro da variação de CPU compartilhada do container. A outbox de C não drenou no limite de 900 s, como no G7 (784 s a 41 ev/s): é o gargalo do publisher descrito na ADR-012 (Proposed, D-06 com o arquiteto), não mudou no G8.

## 6. ADR-012/013 aceitas (D-06), passos 1 e 2 da ADR-012

Aceitas pelo arquiteto em 2026-11-28 21:40 BRT. Publisher sem espera depois de lote cheio e todo publicado (`PollingLoop` com `'more'`); índice parcial `ix_outbox_pending` (migration 0004). ADR-013 sem código.

| Comando | Resultado |
|---|---|
| `migration:up` / `down` / `up` | 0001–0004 sobem e descem |
| `test:schema` | `SCHEMA CHECK: ALL PASSED` (caso novo da 0004) |
| `test/unit/polling-loop.test.ts` | com o `worker.ts` anterior: 1 fail ('more' esperava 200 ms); agora 3 pass |
| `bun run test` | **637 pass, 0 fail**, 75 arquivos, 233 s |
| `test/load/explain.ts` com 15 707 pendentes | `Index Scan using ix_outbox_pending`, 10 linhas, 0,093 ms (G7: sort em disco de 13 MB, 29 ms) |

Carga de novo (`test:load --scenario all`):

| | A. 3 instâncias | B. hot wallet | C. 1 instância |
|---|---|---|---|
| throughput | 338,9 ops/s | 138,7 ops/s | 278,0 ops/s |
| latência p99 | 269 ms | 309 ms | 255 ms |
| 5xx + rede · lock timeouts | 0 % · 0 | 0 % · 0 | 0 % · 0 |
| outbox lag máx. | 35,0 s (G7: 351 s) | 0,2 s | 29,3 s (G7: 783 s) |
| drenagem depois da carga | 17 939 em 7,1 s (2 530 ev/s) | 37 em 0,5 s | 16 820 em 13,6 s (1 235 ev/s) |
| validação | VÁLIDA | VÁLIDA | VÁLIDA |

O cenário A começou com o backlog de 15 707 eventos deixado pela rodada `--no-outbox` do EXPLAIN, então o lag de A está um pouco inflado. Com lag p95 ainda acima de 5 s sob carga contínua, vale a *Revisit condition* da ADR-012 (passo 3, lotes concorrentes por instância), que não foi implementado.
