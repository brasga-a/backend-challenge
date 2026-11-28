# Revisão B — falhas, caos e bugs de lógica (2026-11-28)

> Revisão independente sobre a `main` em `c620567` (G0–G7). Foco: cenários de falha (queda de rede, partição,
> PostgreSQL fora, crash, Keycloak fora, pool esgotado, timeouts) e regras de negócio.
> Nenhum código de produção foi alterado. As reproduções estão em
> [`2026-11-28-revisao-b-falhas/repro/`](2026-11-28-revisao-b-falhas/repro/) e rodam contra o compose de testes
> (são scripts, não `*.test.ts`, para não entrarem no `bun run test`).
> Autor: Claude (revisor). Segue `AGENTS.md` § Memória compartilhada: revisão de outro modelo, cita arquivo e linha.

## Linha de base

`docker compose -f docker-compose.test.yml up -d --wait` → `bun run migration:up` → `bun run test:schema`
(ALL PASSED) → `env -u BUN_OPTIONS bun run test` → **582 pass, 0 fail** (67 arquivos, 178 s). A suíte oficial
está verde; os achados abaixo são cenários que ela não cobre.

## Resumo

| # | Gravidade | Achado | Reproduzido |
|---|---|---|---|
| G1 | **Grave** | Reset de conexão (ECONNRESET) no meio da transação vira `FAILED` terminal | sim, `r1` |
| G2 | **Grave** | Partição de rede com o PostgreSQL deixa a wallet travada e o request preso sem limite | sim, `r2` |
| G3 | **Grave** | PostgreSQL fora por ~70 s manda todas as mensagens em voo para a DLQ | sim, `r3` |
| M1 | Moderado | Uma wallet travada esgota o pool e derruba as outras wallets e o `/health/ready` da instância | sim, `r4` |
| M2 | Moderado | Liquidações contraditórias aceitas (REFUND→WIN, LOSS→WIN, WIN duplo na mesma BET) | sim, `r7` |
| M3 | Moderado | Consumer sem extensão de visibilidade: lote lento reentrega e gasta `receiveCount` | leitura de código |
| B1 | Baixo | SQL com valores do request impresso em stderr pelo driver; mensagem do driver no corpo do 503 | parcial (`r1`) |
| B2 | Baixo | `classifyPersistenceError` trata SQLSTATE desconhecido (40P01, 40001, 25P02…) como invariante | leitura de código |
| OK | — | SIGKILL com transação aberta, Keycloak fora, reentrega, crash antes do ack | sim, `r5`, `r6` + suíte |

---

## G1 — Reset de conexão vira `FAILED` terminal (Grave)

**Onde:** `src/database/transaction-runner.ts:123-129` + `src/application/persistence-error.ts:197-203`.

`normalizeDatabaseError` copia `error.code` do `DriverException` para `DatabaseError.sqlState`. Num erro de
rede o `code` não é SQLSTATE, é um errno do Node (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`…). Em
`classifyPersistenceError` esse valor não é `undefined`, não começa com `08` e não está em `TRANSIENT_STATES`,
então cai no `return { type: 'INVARIANT' }` final. O use case
(`process-wager-transaction.use-case.ts:124-125`) chama `recordFailed`, que **grava a aposta como `FAILED`
numa transação nova** (o pool abre outra conexão, que funciona).

Consequência: um problema transitório de rede (failover, LB/NAT que reseta conexão ociosa, restart de pgbouncer)
queima a operação para sempre. O provedor recebe `500 retryable:false`; o reenvio com a mesma key é replay de
`FAILED` (500 de novo); pela fila, a mensagem vai direto para a DLQ. Contraria ADR-010 (transitório → 503) e
README §10 ("distinguir transitórios de permanentes").

**Reprodução** (`r1-connection-loss-records-failed.ts`, proxy TCP entre o ORM e o PostgreSQL; a conexão é
resetada logo depois do `FOR UPDATE`):

```
[raw fin] DatabaseError sqlState=undefined   → TRANSIENT → HTTP 503
[raw rst] DatabaseError sqlState=ECONNRESET  → INVARIANT → HTTP 500
[rst] resultado: status=FAILED failureCode=INTERNAL_INVARIANT_VIOLATION
[rst] linhas no banco: [{"kind":"OPENING",...},{"kind":"BET","status":"FAILED","failure_code":"INTERNAL_INVARIANT_VIOLATION"}]
```

O mesmo request com a conexão fechada por FIN (sem `code`) vira 503 corretamente: a diferença é só o tipo de
queda.

**Sugestão (decisão do arquiteto):** em `normalizeDatabaseError`, só tratar `code` como SQLSTATE se casar com
`/^[0-9A-Z]{5}$/`; errno de socket → `TransientError`. Em `classifyPersistenceError`, inverter o padrão: SQLSTATE
desconhecido → `TRANSIENT`/`UNKNOWN`, e `INVARIANT` só para a lista explícita (23514, P0001, 23503, 23502, 42501,
23505 fora das constraints conhecidas). Teste: o próprio `r1` vira teste de integração.

## G2 — Partição de rede trava a wallet sem limite (Grave)

**Onde:** `src/database/transaction-runner.ts:148-156` e `src/database/mikro-orm.config.ts:220-224`.

A transação financeira define só `lock_timeout` (2 s) e `statement_timeout` (5 s). Os dois são **do servidor**:
se os bytes param de chegar (partição, failover com IP flutuante, `docker pause`), o servidor fica em
`idle in transaction` segurando o `FOR UPDATE` da wallet, e o cliente espera para sempre (sem `query_timeout`
no driver nem keepalive TCP). Toda outra instância que tocar essa wallet recebe `LOCK_TIMEOUT` até o TCP morrer
(sem keepalive, horas). O publisher da outbox já se protege com `idle_in_transaction_session_timeout = 10s`
(`outbox.publisher.ts:31`); a transação financeira, que segura o lock mais importante, não. A ADR-001 tem
exatamente isso como *Suggest* (linha 29), não promovido à *Decision*.

**Reprodução** (`r2-network-partition-hangs.ts`, o proxy para de repassar bytes depois do `FOR UPDATE`):

```
[r2] servidor depois de 8 s: [{"state":"idle in transaction","idle_for":"00:00:07.999916"}]
[r2] outra instância na mesma wallet: canceling statement due to lock timeout
[r2] AINDA PRESO depois de 60 s (70.0 s)
```

O pending worker e o publisher têm o mesmo risco do lado do cliente (o `await` nunca volta e o laço daquela
instância para), mas sem segurar a wallet indefinidamente.

**Sugestão:** promover o *Suggest* da ADR-001 (`SET LOCAL idle_in_transaction_session_timeout`, ex. 3 s), e no
driver `query_timeout` acima do `statement_timeout` (ex. 7 s, não conflita com a ADR-001) e `keepAlive: true`.

## G3 — Queda curta do PostgreSQL esvazia a fila na DLQ (Grave)

**Onde:** `src/modules/messaging/application/consumer-outcome.ts:286-289,321-323` +
`infra/localstack/init-sqs.sh` (redrive `maxReceiveCount 5`) + `sqs-wager.consumer.ts:85-110`.

O consumer continua puxando mensagens com o banco fora. Cada uma falha como transitória e recebe visibilidade
`2^receiveCount` s: 2 + 4 + 8 + 16 + 32 ≈ 62 s. No 6º recebimento a redrive policy move para a DLQ. Resultado:
**qualquer queda do PostgreSQL acima de ~1 minuto manda para a DLQ todas as mensagens que estavam na fila**, por
um erro que é transitório. A ADR-011 (linha 26) diz que o redrive é "rede de segurança para transitórios que
**nunca** se resolvem"; o README §3 diz que PostgreSQL e SQS podem ficar temporariamente indisponíveis. Nada se
perde (a DLQ guarda), mas tudo exige redrive manual, e `sqs_dlq_messages_total` não conta (limitação já
documentada).

**Reprodução** (`r3-pg-outage-drains-queue-to-dlq.ts`, tempos de produção: visibility 30 s, teto 60 s, PG fora
por 90 s via proxy):

```
[r3] t+60 s  fila: visíveis=0 em voo=5  DLQ=0
[r3] t+70 s  fila: visíveis=0 em voo=0  DLQ=5
[r3] RESULTADO: 5 apostas enviadas; 0 processadas; 5 na DLQ (receiveCount: 6,6,6,6,6)
```

**Sugestão:** separar "não consegui nem falar com o banco" de "transitório do negócio": com o banco fora, parar
de receber (checar o mesmo probe do `/health/ready` antes do `ReceiveMessage`, ou circuit breaker) e/ou
devolver a visibilidade sem consumir tentativa útil; e/ou aumentar `maxReceiveCount` e o teto do backoff para
cobrir uma janela de indisponibilidade decidida (ex. 15 min). Decisão de ADR.

## M1 — Wallet travada derruba as outras wallets da instância (Moderado)

**Onde:** `src/database/mikro-orm.config.ts:220` (pool único de 10, compartilhado por HTTP, consumer, pending
worker e `/health/ready`).

O lock é por wallet (INV-C02 vale no banco), mas cada request na wallet quente segura **uma conexão do pool**
durante até 2 s esperando o lock. Com ≥ 10 requests nela, o pool acaba e operações em wallets sem disputa
recebem 503 por `acquireTimeout`; o `/health/ready` também cai (o probe disputa o mesmo pool), e o orquestrador
pode tirar a instância de rotação. O C3 passa porque usa poucos requests.

**Reprodução** (`r4-hot-wallet-starves-pool.ts`: wallet A travada por outra conexão, 20 BETs em A e 5 em B):

```
[r4] /health/ready durante a disputa: 503 {"status":"unavailable","checks":{"postgres":{"status":"down",...,"error":"timeout após 1000 ms"}...}}
[r4] wallet FRIA (sem disputa): 503/TRANSIENT_UNAVAILABLE ×5
[r4] REPRODUZIDO: 5/5 requests na wallet fria receberam 503 por causa do pool
```

A ARCHITECTURE §16 cita "pools separados por função" como *Suggest* não implementado, mas não registra este
efeito. **Sugestão:** pool próprio do health (1 conexão) e dos workers; limitar requests concorrentes por wallet
antes de pegar conexão (ou `lock_timeout` menor para quem já vê fila); no mínimo, registrar a limitação com o
número medido.

## M2 — Liquidações contraditórias aceitas (Moderado, pergunta de negócio)

**Onde:** `src/modules/wagering/domain/wager-policy.ts:191-221` (só reversões olham `referenceAlreadyReversed`;
WIN/LOSS com referência não checam se a BET já foi revertida ou liquidada).

**Reprodução** (`r7-settlement-after-reversal.ts`, saldo inicial 100.00, BET 10.00):

```
[r7] BET 10 → REFUND → WIN 50: 201 → 201 → 201; saldo final 150.00   (aposta devolvida E prêmio pago)
[r7] BET 10 → LOSS → WIN 50:   201 → 201 → 201; saldo final 140.00   (perdeu e ganhou)
[r7] BET 10 → WIN 50 → WIN 50: 201 → 201 → 201; saldo final 190.00   (dois prêmios)
```

Ledger e saldo continuam consistentes (`assertLedgerConsistent` passa); o problema é de regra. A interpretação 7
do README do projeto cobre só BET → WIN → REFUND. O enunciado não fecha estes casos e o `AGENTS.md` proíbe inventar
regra: **fica como pergunta ao arquiteto** (ex.: `REFERENCE_ALREADY_REVERSED` para WIN de BET revertida; um
resultado por BET). Se a decisão for aceitar, registrar como interpretação/limitação.

## M3 — Consumer sem extensão de visibilidade (Moderado)

**Onde:** `src/modules/messaging/infrastructure/sqs-wager.consumer.ts:106-132`.

Um lote de até 10 mensagens é processado com grupos em paralelo e mensagens do mesmo grupo em série, tudo dentro
de um único `VisibilityTimeout` (30 s), sem `ChangeMessageVisibility` de renovação. Com o banco lento (lock de 2 s
+ reexecução por 23505 + statement de até 5 s por mensagem), o fim do lote passa de 30 s: a mensagem reaparece
para outra instância enquanto a primeira ainda processa. A correção se mantém (inbox + lock), mas o
`ApproximateReceiveCount` sobe a cada expiração e, somado a G3, leva mensagens boas à DLQ; o `DeleteMessage`
com o handle antigo pode falhar (`consumer.action_failed`). Não reproduzido em tempo de produção (exige banco
lento por > 30 s); a combinação com G2 (partição) torna o caso real. **Sugestão:** heartbeat de visibilidade
por mensagem em voo, ou `MaxNumberOfMessages` menor.

## B1 — Dados do request em logs e respostas de erro (Baixo)

- O MikroORM imprime em stderr, fora do log JSON, a SQL com valores inline em erros de conexão. Visto no `r1`:
  `Connection Error: Error: select ... where "w0"."provider_id" = 'provider-a' and "w0"."idempotency_key" = '...' - write ECONNRESET`.
  Num `insert` a linha teria `amount`. README §12 pede logs sem payload financeiro. Sugestão: `logger`
  próprio do MikroORM ou `debug: false` + `loggerFactory` silencioso.
- `src/database/transaction-runner.ts:131-132` monta `falha de conexão com o banco: ${error.message}` e
  `src/http/error-envelope.ts:172` devolve `error.message` no corpo do 503: a mensagem do driver/pool chega ao
  provedor. Por leitura de código; sem reprodução.

## B2 — SQLSTATE desconhecido vira invariante (Baixo)

`src/application/persistence-error.ts:203`: `40P01` (deadlock), `40001` (serialization), `25P02`, `58030`,
`XX000` e qualquer código novo viram `INVARIANT` → `FAILED` terminal. Hoje não achei caminho de deadlock (a ordem
de lock é sempre wallet → tx, e o claim usa `SKIP LOCKED`), então o risco é baixo; mas o padrão do classificador
é o mesmo de G1 e vale corrigir junto (lista explícita para `INVARIANT`).

---

## O que resistiu (sem achado)

- **SIGKILL com a transação aberta** (`r6`): request em voo cai com ECONNRESET, 0 BET gravada, reenvio com a
  mesma key em outra instância → 201 (saldo 70.00), replay → 200 `idempotentReplay:true`, ledger consistente.
- **Keycloak fora** (`r5`): instância aquecida segue aceitando token válido (201, JWKS em cache); instância nova
  responde 503 `TRANSIENT_UNAVAILABLE` retryable, nunca 401. Observação: o `cacheMaxAge` de 10 min do `jose`
  (`keycloak-token-verifier.ts:84`) força refetch depois de 10 min, mas o token dura 5 min
  (`realm.json` `accessTokenLifespan: 300`), então uma queda longa do Keycloak já impede os clientes de obter
  token antes disso; não é achado.
- **PostgreSQL recusando ou fechando a conexão (ECONNREFUSED/FIN)**: classificada como transitória (503) corretamente; o problema
  é só o RST (G1).
- **Regras e schema**: valor zero, `providerId = "internal"`, OPENING pela API/fila, escala de `Money`, terminal
  imutável, reversão única (índice parcial + `ck_tx_reversal_resolved`) — todas barradas na borda ou no domínio
  antes do banco. Reentrega, crash antes do ack, dois publishers e restart cobertos pela suíte (C1–C8).

## Ordem sugerida de correção

1. G1 + B2 (classificador): pequeno, local, alto impacto.
2. G2 (timeouts de cliente + `idle_in_transaction_session_timeout`): promover o *Suggest* da ADR-001.
3. G3 + M3 (consumer com banco fora): precisa de ADR (janela de indisponibilidade tolerada).
4. M1 (pools) e M2 (regra de negócio): decisões do arquiteto.

## Como rodar as reproduções

```
docker compose -f docker-compose.test.yml up -d --wait
bun run migration:up
env -u BUN_OPTIONS bun --env-file=.env.test docs/reviews/2026-11-28-revisao-b-falhas/repro/r1-connection-loss-records-failed.ts
# r2 … r7 do mesmo jeito; r3 leva ~2,5 min (queda de 90 s), r5 para e religa o Keycloak do compose de testes
```
