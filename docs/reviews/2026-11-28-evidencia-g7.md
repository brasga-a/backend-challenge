# Evidência do G7 (entrega)

> 2026-11-28, branch `g7-delivery` (base `g6-observability` em `b2e3472`; o PR #6 ainda não estava na `main`). Plano: [`docs/plans/2026-11-28-plano-g7.md`](../plans/2026-11-28-plano-g7.md), aprovado às 16:16 BRT. Ambiente: container de nuvem do Claude Code (4 vCPU, 16 GiB, Bun 1.4.4, `dockerd` local), com `env -u BUN_OPTIONS` porque o shell do container exporta `BUN_OPTIONS=--smol`.

## 1. Suíte do zero (critério de saída do handoff)

| Comando | Resultado |
|---|---|
| `docker compose -f docker-compose.test.yml down -v` | ok |
| `docker compose -f docker-compose.test.yml up -d --wait` | postgres, localstack, keycloak healthy |
| `bun run migration:up` | `Migration0001Initial`, `Migration0002ResultBalanceCurrency` |
| `bun run test:schema` | `SCHEMA CHECK: ALL PASSED` |
| `bun run test` | **582 pass, 0 fail**, 67 arquivos, 185,9 s (431 unit + 142 integração + 9 concorrência C1–C8, num processo só) |
| `bun run typecheck` | ok |
| `bun run typecheck:tests` | ok |
| `bun run check:domain-purity` | `domain purity: OK (17 files)` |

`bun run test` com o preload e o `--timeout 60000` (D13) rodou unit, integração e concorrência no mesmo processo sem interferência entre arquivos. Não foi preciso o fallback dos 3 scripts.

## 2. Carga (`bun run test:load --scenario all`, commit `53d712c`)

Relatório completo: [`test/load/REPORT.md`](../../test/load/REPORT.md). O código de produção (`src/**`) não mudou depois desse commit.

| Cenário | Throughput | p50 / p95 / p99 cliente | Erros | Outbox lag máx. | Validação |
|---|---|---|---|---|---|
| A. 3 instâncias, 100 wallets | 355,4 ops/s | 80,8 / 192,0 / 240,9 ms | 1 de rede em 21 321 | 350,9 s | ledger ok, 100/100 |
| B. 3 instâncias, 1 wallet | 124,0 ops/s | 259,2 / 349,6 / 423,0 ms | 0 | 51,3 s | ledger ok, 1/1 |
| C. 1 instância, 100 wallets | 258,0 ops/s | 120,5 / 172,6 / 196,5 ms | 0 | 782,9 s | ledger ok, 100/100 |

0 respostas 409, 0 lock timeouts, 0 `outbox_publish_failures_total` nos três cenários. Achados: [ADR-012](../adrs/ADR-012-outbox-throughput.md) (vazão da outbox) e [ADR-013](../adrs/ADR-013-hot-wallet.md) (hot wallet), as duas *Proposed*.

## 3. Smoke com 3 réplicas (`bun run smoke`)

`docker compose up -d --wait --scale app=3` (réplicas em 3000–3002) e depois `bun run smoke`, rodado duas vezes, as duas verdes:

```
ok       1. /health/live e /health/ready 200 nas 3 réplicas (sem token)
ok       2. tokens client_credentials do Keycloak (provider-a, operator-cli)
ok       3. sem token → 401
ok       4. POST /wallets com 100.00 BRL → 201, versão 1
ok       5. BET 10.00 → 201 PROCESSED, saldo 90.00 (réplica http://localhost:3001)
ok       6. mesma BET em outra réplica → 200 idempotentReplay:true, mesmo transactionId (réplica http://localhost:3002)
ok       7. mesma Idempotency-Key com outro valor → 409 IDEMPOTENCY_CONFLICT
ok       8. cenário do README §8: 100.00 e duas BETs de 80.00 em paralelo → uma 201, uma 422 INSUFFICIENT_FUNDS (saldo final 20.00)
ok       9. REFUND antes da BET → 202 PENDING_REFERENCE; BET chega; worker aplica o REFUND (saldo de volta a 50.00)
ok      10. BET pela fila wager-transactions.fifo → aplicada pelo consumer
ok      11. POST /wallets/:id/reconciliation em todas as wallets → consistent:true, difference 0.00 (3 wallets)
ok      12. GET /metrics (sem token) em cada réplica

smoke verde
```

Na nuvem, o `docker build` da imagem da app falhou com `SELF_SIGNED_CERT_IN_CHAIN`, por causa do proxy do container. A imagem `wagering-app:dev` foi construída com um Dockerfile temporário que só acrescenta o CA do proxy (fora do repositório), e o compose subiu com `--no-build`. O `Dockerfile` do projeto não mudou.

## 4. Documentação

- `README.md`: guia no topo e enunciado sem alteração (`git diff` do commit `docs(g7): readme do projeto` só com inserções).
- `ARCHITECTURE.md`: §2/§3 iguais ao código, números da carga em §5/§10, §15 com os testes reais, §16 com as limitações medidas.
- `validation-checklist.md`: coluna "Implementado" preenchida; **PASS_WITH_WARNINGS** (0 BLOCKER, 0 MAJOR).
- `docs/gates/README.md`, `design/04` e roadmap G7.5 passam a usar `bun run test` (D13).
