# Design 04 — Estratégia de testes

Runner: `bun test`. **Nada de mock de PostgreSQL ou SQS** fora de `test/unit/` (eliminatório §14).

## Comandos

| Comando | Escopo | Infra |
|---|---|---|
| `bun run test:unit` | domínio, policy, hash canônico | nenhuma |
| `bun run test:integration` | schema, repositórios, use cases, consumer, outbox, auth | `docker compose -f docker-compose.test.yml up -d --wait` |
| `bun run test:concurrency` | C1–C8 | idem |
| `bun run test:load` | carga | idem |
| `bun run test` | unit + integration + concurrency (preload + `--timeout 60000`; `bun test` puro não sobe o env de teste) | idem |

Isolamento: cada arquivo de teste cria wallets com `playerId` aleatório; filas com sufixo por execução (`wager-transactions-<runId>.fifo`) para não haver interferência; banco migrado uma vez por execução.

## Helper universal

```ts
async function assertLedgerConsistent(walletId) {
  // wallet.balance == Σ CREDIT − Σ DEBIT; cadeia balance_before/after contínua;
  // versões contíguas a partir da primeira (1 com OPENING; 2 se a wallet abriu com 0);
  // última wallet_version do ledger == wallet.version; wallet sem lançamentos ⇒ version == 1 e saldo 0
}
```

Chamado no `afterEach` de **todo** teste de integração e concorrência, escopado às wallets do teste (ADR-008). Validar o próprio helper com wallet aberta com e sem `OPENING` e wallet vazia.

## Concorrência (paralelismo real)

| ID | Cenário | Como | Asserção |
|---|---|---|---|
| C1 | mesma BET 50× | `Promise.all` de 50 `fetch` HTTP | 1 PROCESSED, 1 lançamento, 49 `idempotentReplay:true` com mesmo `transactionId` e saldo |
| C2 | 100.00 e 2× BET 80.00 | 2 requests paralelos com externalIds diferentes | 1 PROCESSED, 1 REJECTED `INSUFFICIENT_FUNDS`, saldo 20.00, 1 DEBIT |
| C3 | wallets distintas | (a) 20 wallets × 10 ops paralelas; (b) segura `SELECT … FOR UPDATE` da wallet A numa conexão aberta e dispara ops na wallet B | (a) todas consistentes; (b) ops em B concluem **antes** de liberar A (prova ausência de lock global) |
| C4 | ≥3 instâncias | `Bun.spawn` 3 processos (portas diferentes), requests distribuídos round-robin na **mesma** wallet + enviar mensagens SQS | invariantes |
| C5 | crash após commit, antes do ack | instância com `FAULT_INJECT=crash_after_commit_before_ack`; mensagem reaparece após visibility; outra instância consome | 1 lançamento, inbox detecta duplicata, métrica `inbox_duplicates_total` |
| C6 | dois publishers | 2 processos só com `OUTBOX_ENABLED`, 200 eventos | cada `eventId` recebido ≥1 vez; nenhuma linha publicada 2× por claim concorrente (contar publicações por eventId vindo de processos distintos sem crash = 1) |
| C7 | ROLLBACK/REFUND antes da referência | enviar REFUND, depois BET | REFUND vai a PENDING_REFERENCE → worker aplica; saldo final = inicial |
| C8 | restart | matar todas as instâncias com mensagens em voo e outbox pendente; subir de novo | tudo drena; outbox vazia; invariantes |

Determinismo: timeouts explícitos, `pollUntil(cond, timeoutMs)` em vez de `sleep` fixo; TTL/backoff do pending worker configuráveis por env para testes (`PENDING_BASE_DELAY_MS=50`).

## Carga (`test:load`)

Script Bun: N wallets, mix 60% BET / 30% WIN / 5% LOSS / 5% REFUND, concorrência configurável, duração fixa. Relatório Markdown em `test/load/REPORT.md`: ambiente (CPU, RAM, versões), metodologia, throughput, p50/p95/p99, taxa de erro por status, `wallet_lock_timeouts_total`, `outbox_lag_seconds` máx, e análise honesta (incl. cenário hot wallet: todas as ops numa só wallet).
