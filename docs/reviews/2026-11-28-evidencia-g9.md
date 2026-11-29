# Evidência do G9 (ADR-012 passo 3) e verificação final

> 2026-11-28 (≈ 21:55–22:30 BRT), branch `g9-outbox-concurrency` (de `main` em `f7c9367`, merge do PR #8). Pedido do arquiteto: "Sim e faça o opcional" (merge do G8, lotes concorrentes da ADR-012 e verificação final). Ambiente: container de nuvem do Claude Code (4 vCPU compartilhadas, Bun 1.4.4, `dockerd` local), comandos com `env -u BUN_OPTIONS`.

## 1. Mudança

`OutboxPublisher` com a opção `lanes`: N `PollingLoop` concorrentes por instância, cada um com o seu claim `FOR UPDATE SKIP LOCKED` (não pegam as mesmas linhas). Produção usa 3 laços e pool do publisher 4 (por instância 10 + 4 + 2 = 16 conexões; 3 instâncias = 48 de `max_connections` 100). Ordem entre laços aproximada, como entre instâncias (ADR-005 R2).

| Teste | Na `main` | No G9 |
|---|---|---|
| `test/unit/outbox-lanes.test.ts` (300 eventos, claim que tira da fila) | 1 fail: só 1 lote em voo | 3 lotes em voo, cada evento publicado uma vez |

## 2. Verificação do zero

| Comando | Resultado |
|---|---|
| `docker compose -f docker-compose.test.yml down -v` → `up -d --wait` | postgres, localstack, keycloak healthy |
| `bun run migration:up` | 0001, 0002, 0003, 0004 |
| `bun run test:schema` | `SCHEMA CHECK: ALL PASSED` |
| `migration:down` → `migration:up` | as quatro descem e sobem |
| `bun run typecheck` · `typecheck:tests` · `check:domain-purity` | ok · ok · `domain purity: OK (17 files)` |
| `bun run test` | **639 pass, 0 fail**, 76 arquivos, 238 s |
| `bun run test:load --scenario all` | 3 cenários válidos (abaixo) |
| `docker compose up -d --wait --no-build --scale app=3` + `bun run smoke` | **12/12, smoke verde** |

Para o smoke, a imagem `wagering-app:dev` foi construída com um Dockerfile temporário que instala a CA do proxy do container (o `docker build` direto falha com `SELF_SIGNED_CERT_IN_CHAIN`, ver MEMORY "Aprendizados"); o `Dockerfile` do repositório não mudou.

## 3. Carga

| | A. 3 instâncias, 100 wallets | B. hot wallet | C. 1 instância |
|---|---|---|---|
| throughput | 342,6 ops/s | 134,1 ops/s | 239,8 ops/s |
| latência p99 | 252 ms | 328 ms | 299 ms |
| 5xx + rede · lock timeouts | 0 % · 0 | 0 % · 0 | 0 % · 0 |
| **outbox lag máx.** (G8 · G7) | **1,6 s** (35 s · 351 s) | 0,2 s | **0,2 s** (29 s · 783 s) |
| backlog no fim da carga | 4 | 0 | 0 |
| validação | ledger ok, 100/100, 0 × 409 | ledger ok, 1/1, 0 × 409 | ledger ok, 100/100, 0 × 409 |

O lag máximo ficou abaixo dos 5 s da *Revisit condition* da ADR-005/ADR-012 nos três cenários. O cenário C caiu de 278 para 240 ops/s: com 1 instância, os 3 laços do publisher disputam a mesma CPU com o fluxo HTTP; o trade-off é publicar em tempo real em vez de acumular backlog.

## 4. Confronto com o README (§5 Restrições invioláveis, §14 Falhas eliminatórias)

| Item | Como está garantido | Evidência |
|---|---|---|
| Sem `number` para dinheiro | `Money` com string/bigint; `Number()` em `src/` só em contagens e versões (métricas, reconciliação) | `grep` em `src/`; testes de `Money` |
| Saldo negativo por race | `FOR UPDATE` da wallet + `CHECK (balance_amount >= 0)` | C1–C8; README §8 no smoke |
| Débito/crédito duplicado | idempotência persistente (`uq_tx_provider_key`/`_external`), inbox, `uq_tx_single_reversal`, `uq_tx_single_settlement` | testes de integração e concorrência; carga com 0 × 409 |
| Idempotência só em memória | nenhuma: `KeyedGate` e mapas do consumer não decidem resultado | ADR-001, ADR-004 |
| Correto só com uma instância | carga e smoke com 3 instâncias; portão por wallet é por instância e não é garantia | cenários A/B; smoke 12/12 |
| Evento antes do commit | só o `OutboxPublisher` publica, depois do commit | `grep SendMessage`; testes de outbox |
| Ledger auditável | ledger imutável (trigger), reconciliação | test:schema; reconciliação 100/100 |
| Mocks de PostgreSQL/SQS | só em `test/unit/`; integração e concorrência com PostgreSQL e LocalStack reais | `grep mock(` em `test/integration` vazio |
| Garantias no schema (§5.9) | unicidade, imutabilidade e não-negatividade em constraints/índices/triggers (0001–0004) | `test:schema` |

Nenhuma falha eliminatória aberta. A regra "BET com resultado não volta" (ADR-007 R1) é interpretação, checada sob o lock da wallet e sem constraint própria (ARCHITECTURE §16).
