# Relatório do teste de carga

> Rodada oficial de 2026-11-28 às 16:25 BRT, no commit `53d712c` (branch `g7-delivery`). Comando: `bun run test:load --scenario all`, com o compose de testes recriado do zero (`down -v` → `up -d --wait` → `migration:up`). JSON bruto da rodada em `test/load/results/` (fora do git). Plano e método: [`docs/plans/2026-11-28-plano-g7.md`](../../docs/plans/2026-11-28-plano-g7.md), D1–D16.

## Rodada final (G9)

> 2026-11-28 (≈ 22:00 BRT), depois da ADR-012 completa (G8: sem espera com lote cheio e índice parcial `ix_outbox_pending`; G9: 3 laços concorrentes do publisher por instância). Mesmo ambiente e metodologia descritos abaixo; comando `bun run test:load --scenario all`. Evidência: [`docs/reviews/2026-11-28-evidencia-g9.md`](../../docs/reviews/2026-11-28-evidencia-g9.md).

| | A. 3 instâncias, 100 wallets | B. hot wallet | C. 1 instância |
|---|---|---|---|
| throughput | 342,6 ops/s | 134,1 ops/s | 239,8 ops/s |
| latência p99 | 252 ms | 328 ms | 299 ms |
| 5xx + rede · lock timeouts | 0 % · 0 | 0 % · 0 | 0 % · 0 |
| **outbox lag máx.** (G8 · G7) | **1,6 s** (35 s · 351 s) | 0,2 s | **0,2 s** (29 s · 783 s) |
| backlog no fim da carga | 4 | 0 | 0 |
| validação | ledger ok, 100/100, 0 × 409 | ledger ok, 1/1, 0 × 409 | ledger ok, 100/100, 0 × 409 |

O lag máximo ficou abaixo dos 5 s do gatilho da ADR-005/ADR-012 nos três cenários: o gargalo da outbox descrito abaixo foi resolvido. O cenário C caiu de 278 para 240 ops/s, porque com 1 instância os 3 laços do publisher disputam a mesma CPU com o HTTP; o trade-off é publicar em tempo real em vez de acumular backlog. A ADR-012 e a ADR-013 estão *Accepted*.

O restante deste relatório é a **rodada do G7**, mantida como histórico: foi ela que encontrou o gargalo.

## Resumo (rodada do G7)

- **Correção sob carga:** nos três cenários, 0 respostas 409, 0 lock timeouts e 0 erros 5xx. Depois de cada cenário, ledger e reconciliação bateram em **todas** as wallets (100/100, 1/1, 100/100). A única falha foi 1 erro de rede em 21 321 pedidos.
- **Throughput HTTP:** 355 ops/s com 3 instâncias e 100 wallets, 258 ops/s com 1 instância e 124 ops/s numa wallet só (hot wallet). A latência no cliente ficou com p99 entre 197 e 423 ms.
- **Gargalo encontrado: a outbox.** Ela publica cerca de **40 eventos/s por instância**, enquanto a escrita gera de 5 a 7 vezes isso. Com 3 instâncias o lag chegou a **351 s** e o backlog a 40 818 eventos. Nenhum evento se perdeu: todos foram publicados depois da carga. Mesmo assim, o gatilho de revisão da ADR-005 (lag p95 > 5 s) disparou. Proposta: [ADR-012](../../docs/adrs/ADR-012-outbox-throughput.md) (*Proposed*).
- **Hot wallet:** o lock serializa como esperado (p99 de espera ≤ 0,5 s, abaixo do `lock_timeout` de 2 s), mas passa do gatilho da ADR-001 (p99 de espera > 100 ms). Proposta: [ADR-013](../../docs/adrs/ADR-013-hot-wallet.md) (*Proposed*).

## Ambiente

| Item | Valor |
|---|---|
| Máquina | container de nuvem, 4 vCPU Intel Xeon @ 2,10 GHz, 16 GiB |
| Processos na mesma máquina | gerador de carga, 1 ou 3 instâncias da app, PostgreSQL, LocalStack e Keycloak (D11) |
| Runtime | Bun 1.4.4 (sem `BUN_OPTIONS`; o shell do container exporta `--smol`, retirado com `env -u BUN_OPTIONS`) |
| PostgreSQL | 16.16 (alpine, `tmpfs`), `max_connections` = 100 |
| LocalStack | 4.14.0 (SQS) |
| Pool por instância | 10 conexões (`acquireTimeoutMillis` 1500) + 2 do publisher → 3 × 12 = 36 < 100 (ADR-002) |
| Configuração da app | todas as instâncias com HTTP, consumer, publisher e worker de pendências ligados (D1) |

## Metodologia

- **Entrada:** só HTTP, `POST /wagering/transactions` com JWT real de `provider-a` (D3, D12). Os pedidos vão em round-robin entre as instâncias.
- **Carga em laço fechado:** 32 usuários virtuais. Cada um manda o próximo pedido quando o anterior volta, **sem retry**, e um 503 contaria como erro (D5). Cada cenário tem 10 s de aquecimento (descartados) e 60 s medidos.
- **Mix:** 60% BET, 30% WIN, 5% LOSS e 5% REFUND, o mix de `design/04`. O realizado no cenário A foi 60,5 / 29,5 / 5,1 / 4,9. Os valores saem de uma lista fixa de strings, e cada wallet abre com 100000.00. O REFUND sempre referencia uma BET aplicada da mesma wallet e rodada (D4).
- **Latência:** medida no cliente com `performance.now()`, com percentis por *nearest-rank* sobre todas as amostras. Os números de lock vêm do servidor: delta dos histogramas do `/metrics` somado entre instâncias. Eles são o **limite superior do balde** (≤), não um valor exato (D7).
- **Outbox:** a gauge `outbox_lag_seconds` foi lida a cada 1 s em todas as instâncias. Ela é amostrada pelo servidor a cada 5 s, então a resolução é de 5 s. Depois da carga, a drenagem foi medida no banco (D8).
- **Validação (D10):** depois de cada cenário, `assertLedgerConsistent` e `POST /wallets/:id/reconciliation` em todas as wallets. A rodada é inválida se algum dos dois falhar ou se aparecer um 409.

## Resultados

| | A. Distribuído | B. Hot wallet | C. Base |
|---|---|---|---|
| Instâncias × wallets | 3 × 100 | 3 × 1 | 1 × 100 |
| Operações medidas (60 s) | 21 321 | 7 438 | 15 480 |
| **Throughput** | **355,4 ops/s** | **124,0 ops/s** | **258,0 ops/s** |
| Latência cliente p50 | 80,8 ms | 259,2 ms | 120,5 ms |
| Latência cliente p95 | 192,0 ms | 349,6 ms | 172,6 ms |
| Latência cliente p99 | 240,9 ms | 423,0 ms | 196,5 ms |
| Latência cliente máx. | 400,7 ms | 699,9 ms | 279,2 ms |
| Respostas | 201: 21 320 · rede: 1 | 201: 7 438 | 201: 15 480 |
| Taxa de erro (5xx + rede) | 0,005% (1) | 0% | 0% |
| 409 / 422 / 202 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Lock wait p50 / p99 (servidor) | ≤ 5 ms / ≤ 100 ms | ≤ 250 ms / ≤ 500 ms | ≤ 5 ms / ≤ 25 ms |
| Lock hold p99 (servidor) | ≤ 250 ms | ≤ 25 ms | ≤ 100 ms |
| Processamento HTTP p99 (servidor) | ≤ 250 ms | ≤ 500 ms | ≤ 250 ms |
| `wallet_lock_timeouts_total` | 0 | 0 | 0 |
| `idempotency_unique_retry_total` | 0 | 0 | 0 |
| `outbox_publish_failures_total` | 0 | 0 | 0 |
| Eventos gravados / publicados durante a rodada | 47 168 / 6 340 | 16 441 / 9 418 | 34 457 / 2 280 |
| **Outbox lag máx.** | **350,9 s** | 51,3 s | **782,9 s** |
| Backlog no fim → drenagem | 40 828 → 352 s (116 ev/s) | 7 023 → 52 s (136 ev/s) | 32 177 → 784 s (41 ev/s) |
| Validação | ledger ok · 100/100 · **válida** | ledger ok · 1/1 · **válida** | ledger ok · 100/100 · **válida** |

Em todos os cenários, cada `wager_transactions_total{status="PROCESSED"}` do servidor bate com as respostas 201 do cliente. A diferença de poucas unidades vem dos pedidos em voo no corte da janela.

### `EXPLAIN` da outbox com backlog (D16, ADR-005 R7)

Medido com 16 442 eventos pendentes, gerados por uma rodada curta com `--no-outbox`, por `test/load/explain.ts`:

| Consulta | Plano | Tempo |
|---|---|---|
| Claim do publisher (`… WHERE published_at IS NULL AND next_attempt_at <= now() ORDER BY occurred_at LIMIT 10 FOR UPDATE SKIP LOCKED`) | `Bitmap Index Scan on ix_outbox_due` → lê **todas** as 16 442 pendentes → `Sort … external merge Disk: 13256kB` → `Limit 10` | **29,3 ms** por lote de 10 |
| Gauge do sampler (`count(*)`, `min(occurred_at)` das pendentes) | `Index Only Scan using ix_outbox_due` (16 442 heap fetches) | 10,1 ms (≪ 5 s do intervalo) |

O índice `ix_outbox_due (next_attempt_at, occurred_at)` serve o filtro, mas não serve a ordenação. O custo do claim cresce **linearmente com o backlog**: cada lote de 10 ordena todas as linhas pendentes, inclusive em disco. Com o backlog de 40 mil, isso fica perto de 70 ms por lote. O sampler não é problema.

## Análise

**1. Correção não cedeu à carga.** Com até 3 instâncias, as transações disputaram a mesma wallet (B) ou se espalharam por 100 (A, C) sem lost update, débito duplo ou saldo negativo. O ledger e a reconciliação bateram no fim de cada cenário. É o resultado que importa no desafio (README §8, §13), e ele se manteve com 44 mil transações.

**2. Escalar de 1 para 3 instâncias rendeu 1,38× (258 → 355 ops/s), não 3×.** O lock não explica o ganho pequeno: no cenário A, o p99 de espera ficou em ≤ 100 ms e o p50 em ≤ 5 ms. O teto é a **CPU compartilhada**. Quatro vCPUs rodam ao mesmo tempo o gerador, três processos Bun, PostgreSQL, LocalStack e Keycloak. O lock hold p99 subiu de ≤ 100 ms (C) para ≤ 250 ms (A) com o mesmo trabalho por transação, sinal de processos esperando CPU. Com a app e o banco em máquinas separadas, o número absoluto seria outro. Os cenários servem para comparar entre si, não com produção.

**3. Hot wallet: o comportamento é o previsto pela ADR-001.** Numa wallet só, as transações passam uma de cada vez pelo `FOR UPDATE`. O lock fica segurado por ≤ 25 ms no p99, e a média implícita é cerca de 8 ms (1 / 124 ops/s). Com 32 usuários na fila, cada pedido espera em média uns 31 × 8 ms ≈ 250 ms, que é exatamente o p50 de espera medido (≤ 250 ms). Não houve nenhum `LOCK_TIMEOUT`, porque a fila andou mais rápido que os 2 s do `lock_timeout`. O limite é estrutural: com lock pessimista, uma wallet faz no máximo 1 / (tempo segurado) operações por segundo. O p99 de espera passou dos 100 ms do gatilho da ADR-001. Para wallet de jogador isso é aceitável, mas não para uma wallet "da casa" ou de jackpot. Ver ADR-013.

**4. A outbox é o gargalo de verdade, e a causa está no código, não no banco.** A vazão de drenagem foi de 41 eventos/s com 1 instância e de 116 a 136 com 3, ou seja, cerca de **40 eventos/s por instância**. Isso bate com o laço do publisher: um lote de 10 por ciclo e **200 ms de espera entre ciclos mesmo quando o lote veio cheio** (`busyDelayMs` em `outbox.publisher.ts`). Somados o claim (de 30 a 70 ms com backlog) e o `SendMessageBatch`, dá cerca de 10 eventos a cada 250 ms por instância. A escrita gera cerca de 2,2 eventos por operação (`WagerTransactionProcessed` + `WalletBalanceChanged`), ou 670 a 780 eventos/s. Por isso o backlog cresce durante toda a carga e o lag chega a minutos. **Nenhum evento foi perdido nem publicado antes do commit**: todos saíram depois, e a garantia do README §11 está de pé. O que falha é o prazo. O gatilho da ADR-005 (lag p95 > 5 s) disparou. A [ADR-012](../../docs/adrs/ADR-012-outbox-throughput.md) propõe, em ordem de custo: sem espera quando o lote vem cheio, lotes maiores ou vários lotes por ciclo, e o índice parcial `(occurred_at) WHERE published_at IS NULL` da ADR-005 R7, que o `EXPLAIN` acima justifica.

**5. O que não deu para ver.**
- **INSUFFICIENT_FUNDS** e **reversões negativas** não apareceram (0 respostas 422), porque as wallets abrem com 100000.00. Esses caminhos estão cobertos por C2 e pelos testes de regra, não pela carga.
- **SQS como entrada** ficou fora (D3).
- **Coordinated omission:** em laço fechado, quando o servidor fica lento o gerador também desacelera, então a cauda real sob uma taxa fixa de chegada seria maior que a medida.
- **1 erro de rede** em A (`fetch` sem resposta) não foi investigado a fundo. O pedido não foi reenviado, e a validação do ledger mostra que, se ele foi aplicado, foi aplicado uma vez só.
- Não houve **variação de concorrência** (só 32) nem repetição da rodada para medir a variância entre execuções. Quem quiser repetir: `bun run test:load --scenario all --concurrency 16`.

## Como reproduzir

```
docker compose -f docker-compose.test.yml down -v
docker compose -f docker-compose.test.yml up -d --wait
bun run migration:up
bun run test:load --scenario all
# EXPLAIN com backlog
bun run test:load --scenario distributed --duration 20 --warmup 2 --no-outbox
bun --env-file=.env.test test/load/explain.ts
```

Parâmetros: `--scenario distributed|hot|single|all`, `--duration`, `--warmup`, `--concurrency`, `--wallets`, `--seed`, `--no-outbox`, `--drain-timeout` (segundos, padrão 900). No container de nuvem do Claude Code, use `env -u BUN_OPTIONS bun run test:load …`.
