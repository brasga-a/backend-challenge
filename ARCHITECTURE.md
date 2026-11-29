# ARCHITECTURE.md — Distributed Wagering Processor

> Documento de decisões. Cada seção diz **o que** foi escolhido, **por quê**, e **o que custa** (trade-off).
> O detalhamento executável está em [`docs/`](docs/README.md): `adrs/`, `spec/`, `design/`, `invariantes/`, `gates/`.
> Siglas como **Gn** (gate do [roadmap](docs/gates/roadmap.md)), **Dn** (decisão de um plano em [`docs/plans/`](docs/plans/)), "conformidade D-n" e "revisão A/B" (relatórios em [`docs/reviews/`](docs/reviews/)) apontam para a origem de cada decisão; não é preciso lê-los para entender este documento.

### Índice das decisões (ADRs)

Todas *Accepted*. As ADRs são a fonte da verdade; este documento resume.

| ADR | Decisão | Onde aqui |
|---|---|---|
| [001](docs/adrs/ADR-001-pessimistic-wallet-lock.md) | lock pessimista por wallet (`SELECT … FOR UPDATE`) antes de qualquer leitura | §5 |
| [002](docs/adrs/ADR-002-mikroorm.md) | MikroORM com `EntitySchema`, `em.fork()` por operação, `numeric` como string | §2, §3, §4 |
| [003](docs/adrs/ADR-003-money-bigint-strict-scale.md) | `Money` em `bigint` com escala estrita de 2 casas, sem normalizar | §4 |
| [004](docs/adrs/ADR-004-idempotency-two-layers.md) | idempotência em duas camadas persistentes (inbox + transação) e `payloadHash` canônico | §6 |
| [005](docs/adrs/ADR-005-outbox-skip-locked.md) | transactional outbox com `FOR UPDATE SKIP LOCKED` | §10 |
| [006](docs/adrs/ADR-006-keycloak-client-credentials.md) | Keycloak com `client_credentials`; wallet tem dono (1º provider) | §8, §11 |
| [007](docs/adrs/ADR-007-single-reversal-per-reference.md) | uma reversão por referência, de qualquer tipo; BET com resultado não volta | §8 |
| [008](docs/adrs/ADR-008-test-environment-docker-compose.md) | compose de testes dedicado (PostgreSQL, LocalStack e Keycloak reais) | §15 |
| [009](docs/adrs/ADR-009-pending-reference-retry.md) | referência ausente → `PENDING_REFERENCE` + worker com backoff e TTL | §9 |
| [010](docs/adrs/ADR-010-error-contract.md) | contrato de erros: `failureCode`, status HTTP, `FAILED` | §7, §8.1, §12 |
| [011](docs/adrs/ADR-011-sqs-consumer.md) | consumer SQS: classificação de erros, retry, DLQ e shutdown | §10 |
| [012](docs/adrs/ADR-012-outbox-throughput.md) | vazão da outbox: sem espera com lote cheio, índice parcial, 3 laços por instância | §10 |
| [013](docs/adrs/ADR-013-hot-wallet.md) | hot wallet: manter o lock pessimista e registrar o limite | §5, §16 |
| [014](docs/adrs/ADR-014-single-settlement-per-bet.md) | um resultado (WIN/LOSS) por BET | §8 |

---

## 1. Visão geral

```
  Provider / operator (máquinas) ──client_credentials──► Keycloak ──► JWT
            │
            │ HTTP + Bearer (JWT validado localmente via JWKS)
            ▼
 ┌──────────────────────────── N instâncias (≥3) ─────────────────────────────┐
 │  HTTP Controller ─┐                                                       │
 │                   ├──► ProcessWagerTransactionUseCase ──► PostgreSQL       │
 │  SQS Consumer ────┘         (mesma transação SQL:                          │
 │                              inbox + tx + wallet + ledger + outbox)        │
 │                                                                            │
 │  OutboxPublisher ──(FOR UPDATE SKIP LOCKED)──► SQS wagering-events.fifo    │
 │  PendingReferenceWorker ──(SKIP LOCKED + backoff)──► reprocessa referências│
 └────────────────────────────────────────────────────────────────────────────┘
        ▲
 SQS wager-transactions.fifo ──(maxReceiveCount)──► wager-transactions-dlq.fifo
```

**Princípio central:** o **PostgreSQL é a fonte da verdade** para todas as invariantes. SQS FIFO, deduplicação do broker e cache são otimizações; nenhuma garantia depende deles.

---

## 2. Stack e justificativas

| Item | Escolha | Por quê |
|---|---|---|
| Runtime | Bun 1.x | obrigatório |
| Framework | NestJS | obrigatório; DI facilita portas/adaptadores |
| ORM | **MikroORM** 6 | Unit of Work + Identity Map explícitos, `em.transactional()` com `em.fork()` por operação. Preferência do avaliador. O lock da wallet é `em.findOne(…, { lockMode: LockMode.PESSIMISTIC_WRITE })` no `em` da transação (ADR-001, ADR-002), que gera `SELECT … FOR UPDATE`; o `SET LOCAL lock_timeout` vale porque roda no mesmo `em` (conformidade D-05) |
| Banco | PostgreSQL 16 | `numeric` exato, `FOR UPDATE`, `SKIP LOCKED`, constraints/triggers |
| Mensageria | SQS via **LocalStack** | obrigatório; FIFO + DLQ com redrive |
| IdP | **Keycloak** (Docker Compose, realm importado) | IdP externo, sobe com `docker compose up`, OAuth2 client credentials para máquinas |
| Logs | pino 10 (JSON), direto, sem `nestjs-pino` | estruturado, rápido; contexto por `AsyncLocalStorage` próprio também fora do HTTP (consumer, workers) — plano do G6, D1 |
| Métricas | prom-client 15 (`/metrics`, `Registry` próprio) | padrão Prometheus; só `src/modules/observability/metrics/` importa o `prom-client` |
| JWT | `jose` (JWKS remoto com cache) | validação local, sem round-trip por request |

---

## 3. Estrutura de código (hexagonal por módulo)

```
src/
  shared/            Money, erros de domínio, hash canônico, backoff, portas Clock/IdGenerator (puros)
  application/       portas da aplicação (TransactionRunner, repositórios, observers, MonotonicClock), erros
  config/            env validado por zod (falha rápida no boot)
  database/          MikroORM config, TransactionRunner (fork por operação, timeouts por transação)
  http/              middleware de correlação, envelope de erro (ADR-010), validação
  infrastructure/    logger pino + contexto, cliente SQS, host dos workers
  modules/
    wallet/          domain/ application/ infrastructure/ http/   (inclui a reconciliação)
    wagering/        domain/ application/ infrastructure/ http/   (use case, pending worker)
    messaging/       domain/ application/ infrastructure/        (inbox, outbox, publisher, consumer SQS)
    auth/            application/ infrastructure/ http/           (AuthGuard, TokenVerifierPort, Keycloak)
    observability/   health/ metrics/                             (WagerMetrics, MetricsSampler)
  main.ts            bootstrap HTTP + workers (HTTP_ENABLED, CONSUMER_ENABLED, OUTBOX_ENABLED, PENDING_WORKER_ENABLED)
migrations/          SQL versionado (0001 a 0004) + wrappers MikroORM com down()
scripts/             migrate, test-schema, check-domain-purity, smoke-dev
test/                unit/ integration/ concurrency/ schema/ load/ support/
```

`bun run check:domain-purity` falha se qualquer `domain/` ou `src/shared/` importar `@nestjs/*`, `@mikro-orm/*`, `pg` ou `@aws-sdk/*`.

Regras de dependência: `domain` não importa NestJS, MikroORM nem nada de infraestrutura. `application` depende só de `domain` e de **portas** (interfaces). `infrastructure` implementa as portas.

As entidades de domínio são **classes puras**; o mapeamento MikroORM usa `EntitySchema` (sem decorators no domínio) e reidrata via `rehydrate()`.

---

## 4. Dinheiro (`Money`)

Decisão: [ADR-003](docs/adrs/ADR-003-money-bigint-strict-scale.md).

- **Representação interna:** `bigint` em unidades menores (centavos), escala fixa 2. Exato, sem dependência externa, operações são só soma/subtração.
- **Entrada:** string que casa `^(0|[1-9]\d{0,15})\.\d{2}$`. Rejeita `NaN`, `Infinity`, notação científica, vazio, sinal negativo, e qualquer escala ≠ 2 (inclusive `"25"` e `"25.5"`). Decisão: **escala estrita** em vez de normalizar — o contrato diz "sempre com escala fixa de 2 casas"; aceitar variações abre espaço para hashes de payload diferentes para o mesmo valor.
- **Arredondamento:** nunca acontece. Não há multiplicação/divisão no domínio; valores com mais casas são rejeitados, não arredondados.
- **Moeda:** ISO-4217 (`^[A-Z]{3}$`). Operações entre moedas diferentes lançam `CurrencyMismatchError`. Modelo multi-moeda; operação assume BRL.
- **Persistência:** `amount numeric(20,2)` + `currency char(3)`. O driver `pg` devolve `numeric` como string → `Money.fromStored(amount, currency)` (mesma escala 2, aceita sinal e até 18 dígitos inteiros). Nunca passa por `number` (ADR-002).

---

## 5. Concorrência — **lock pessimista por wallet**

**Decisão:** toda operação financeira abre uma transação e executa `SELECT … FROM wallets WHERE id = $1 FOR UPDATE` **antes** de qualquer leitura de idempotência (inclusive a inbox) ou regra de negócio (ADR-001).

Por quê:
- A unidade de concorrência é a `walletId`; o lock é **por linha**, então wallets diferentes processam em paralelo (sem lock global — restrição 6).
- Duplicatas concorrentes da mesma operação **enfileiram no lock**; a segunda a entrar já enxerga a primeira commitada e vira replay. Isso resolve o cenário "mesma aposta 50× em paralelo" sem retry.
- A referência de `REFUND`/`ROLLBACK` pertence obrigatoriamente à mesma wallet, então seu estado também está protegido pelo mesmo lock.
- Cada transação adquire **um único** lock de wallet → **sem deadlock** por ordem de aquisição.
- É a estratégia mais fácil de provar correta e de explicar.

Trade-offs aceitos:
- **Hot wallet** serializa: throughput por wallet ≈ 1 / tempo segurado. Medido no `test:load` (cenário B): **134 ops/s** numa wallet só na rodada final do G9 (124 no G7), lock hold p99 ≤ 25 ms, espera p99 ≤ 0,5 s, 0 timeouts. Aceitável para wallet de jogador (concorrência real por jogador é baixa); wallet "da casa" fica para a [ADR-013](docs/adrs/ADR-013-hot-wallet.md).
- **Pool:** 10 conexões por instância (`acquireTimeoutMillis` 1500 → 503 `TRANSIENT_UNAVAILABLE`) + 4 do publisher (3 laços + 1, ADR-012) + 2 do health; com 3 instâncias, 48 conexões contra `max_connections` 100.
- Proteção contra espera infinita: `SET LOCAL lock_timeout = '2s'`, `statement_timeout = '5s'` e `idle_in_transaction_session_timeout = '3s'` (G8). Estouro → erro **transitório** (HTTP 503 / SQS retry), contabilizado em `wallet_lock_timeouts_total`.
- **Partição de rede (G8):** os timeouts acima são do servidor; o driver tem `query_timeout` de 12 s e `keepAlive`, e a conexão que estoura o `query_timeout` é destruída (não volta ao pool). Numa partição depois do `FOR UPDATE`, o servidor solta o lock em ~3 s e o request termina em 503 em ~12 s (`test/integration/chaos-connection.test.ts`).
- **Portão por wallet (G8):** antes de pegar conexão do pool, a transação financeira passa por um portão em memória por `walletId` (1 por instância). Os demais esperam fora do pool por até 2 s e recebem `LOCK_TIMEOUT`. Não é garantia de correção (essa é o `FOR UPDATE`); só impede que uma wallet disputada esgote o pool e derrube as outras. O `/health/ready` tem pool próprio de 2 conexões (`chaos-pool.test.ts`).

Defesa em profundidade no schema (o lock é a estratégia, o schema é a rede de segurança):
- `CHECK (balance_amount >= 0)` na wallet;
- `UNIQUE (wallet_id, wallet_version)` no ledger — um lost update produziria versão duplicada e falharia;
- `version` só incrementa quando o saldo muda; o `UPDATE` da wallet usa `WHERE id = $1 AND version = $expected` como verificação adicional.

### 5.1 Garantias no banco (schema)

O enunciado (§5.9) pede unicidade, imutabilidade e não-negatividade **no schema**, não só no código. Cada garantia abaixo vale mesmo que o código tenha um bug; `bun run test:schema` exercita as constraints e os triggers direto no SQL ([`test/schema/schema-check.sql`](test/schema/schema-check.sql); [`spec/02-database.md`](docs/spec/02-database.md)).

| Garantia | Como o banco garante | Migration |
|---|---|---|
| Saldo nunca negativo | `CHECK (balance_amount >= 0)` em `wallets`; `balance_before/after >= 0` no ledger | 0001 |
| Ledger imutável (restrição 5) | triggers `trg_ledger_append_only` (`BEFORE UPDATE OR DELETE`) e `trg_ledger_no_truncate` → exceção | 0001 |
| Aritmética do lançamento | `ck_ledger_arithmetic`: CREDIT ⇒ `after = before + amount`, DEBIT ⇒ `after = before − amount`; `amount > 0` | 0001 |
| Sem lost update | `UNIQUE (wallet_id, wallet_version)` no ledger; um lançamento por transação (`UNIQUE (wallet_id, transaction_id)`) | 0001 |
| Moeda do lançamento = moeda da wallet | FK composta `(wallet_id, currency) → wallets (id, currency)` | 0001 |
| Idempotência persistente | `UNIQUE (provider_id, idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)`; inbox com PK `(consumer_name, message_id)` | 0001 |
| Uma reversão por referência (ADR-007) | índice único parcial `uq_tx_single_reversal (reference_transaction_id) WHERE status = 'PROCESSED' AND kind IN ('REFUND','ROLLBACK')` | 0001 |
| Um resultado por BET (ADR-014) | índice único parcial `uq_tx_single_settlement … WHERE status = 'PROCESSED' AND kind IN ('WIN','LOSS')` | 0003 |
| Estado terminal não muda | trigger `trg_tx_terminal` (UPDATE de `PROCESSED`/`REJECTED`/`FAILED` → exceção); `trg_tx_no_delete`, `trg_tx_no_truncate` | 0001 |
| Coerência do registro | `ck_tx_failure_code` (só `REJECTED`/`FAILED` têm código), `ck_tx_processed_at`, `ck_tx_pending_schedule`, `ck_tx_reference_required`, `ck_tx_reversal_resolved`, `ck_tx_settlement_resolved`, `ck_tx_no_self_reference`, `ck_tx_opening_internal` | 0001–0003 |
| Dono da wallet imutável (ADR-006) | `owner_provider_id` + trigger `trg_wallet_owner_immutable` | 0003 |
| Uma wallet por jogador e moeda | `UNIQUE (player_id, currency)` | 0001 |
| Dinheiro exato | `numeric(20,2)` em todas as colunas de valor; moeda `char(3)` com `CHECK` ISO-4217 | 0001 |

Índices de trabalho: `ix_tx_pending_due` (pendências vencidas, parcial), `ix_tx_ref_external` (busca da referência), `ix_outbox_due` e `ix_outbox_pending` (claim da outbox, parciais em `published_at IS NULL`). Toda migration tem `down()`, testado com `migration:down` → `migration:up`.

Alternativas descartadas: *optimistic locking* (muitos conflitos em hot wallet, retry complica o replay); *UPDATE atômico condicional* (rápido, mas o ledger precisa de `balance_before`, o que exige ler sob lock de qualquer forma).

---

## 6. Idempotência

Duas camadas, ambas **persistentes**:

| Camada | Chave | Protege contra |
|---|---|---|
| Inbox (só SQS) | `(consumer_name, message_id)` PK | redelivery da **mesma mensagem** |
| Transação | `UNIQUE (provider_id, idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)` | a **mesma operação** chegando por HTTP e SQS, ou com messageIds diferentes |

- `Idempotency-Key` (header) é obrigatório e é a fonte da verdade. Default recomendado ao provedor: `{providerId}:{externalTransactionId}`.
- **payloadHash** = `sha256` hex do **JSON canônico** (chaves ordenadas recursivamente, sem espaços, UTF-8) dos campos de negócio: `providerId, externalTransactionId, playerId, walletId, roundId, gameId, kind, money{amount,currency}, referenceExternalTransactionId` (omitido se ausente). Header, `messageId`, `occurredAt` e metadados de transporte **não** entram.
- Mesma key + mesmo hash → **replay**: devolve o resultado original persistido (`status`, `failureCode`, `result_balance` observado na época), com `idempotentReplay: true`.
- Mesma key + hash diferente → **409 `IDEMPOTENCY_CONFLICT`**, nada é alterado.
- Mesmo `externalTransactionId` com key diferente → também conflito, mesmo com hash igual; key e externalId apontando para linhas distintas → conflito (tabela da ADR-004 Decision 5).
- Inbox guarda um **hash de envelope** (`idempotencyKey` + campos de negócio): mesmo `messageId` com conteúdo ou key diferentes → conflito permanente (DLQ).
- Rejeições de negócio **são persistidas** (`REJECTED`) e também viram replay. O replay devolve o **estado persistido atual** (terminal nunca muda; `PENDING_REFERENCE` resolvido devolve o estado resolvido).
- Corrida residual (duas requisições para wallets diferentes com o mesmo externalId) → violação `23505` em `uq_tx_provider_key`/`uq_tx_provider_external` → reexecuta **uma vez**, fora da transação, em `em.fork()` novo, e cai no caminho de replay/conflito. Outro `23505` → `INTERNAL_INVARIANT_VIOLATION`.

---

## 7. Máquina de estados da `WagerTransaction`

```
            create()
               │
            PENDING ──markPendingReference()──► PENDING_REFERENCE ──┐
               │  │                                   │  ▲          │
               │  └──reject()──► REJECTED ◄──reject()─┘  └─(retry)──┘
               │                                      │
               ├──markProcessed()──► PROCESSED ◄──────┘ markProcessed()
               └──fail()─────────► FAILED   ◄──────────── fail()
```

- Terminais: `PROCESSED`, `REJECTED`, `FAILED`. Transicionar a partir deles lança `InvalidTransactionStateError` (erro de programação).
- `PENDING` existe só em memória durante a transação SQL — nunca é commitado como estado final (o use case sempre decide antes do commit). Só `PENDING_REFERENCE` e terminais chegam ao banco.
- `FAILED`: erro permanente de infraestrutura (README §6.3), hoje só `INTERNAL_INVARIANT_VIOLATION`. Como a transação financeira sofreu rollback, o registro `FAILED` é gravado numa **transação nova**, sem ledger nem mudança de saldo (ADR-010). Auditável, raro.
- `OPENING` é interno: criado apenas por `CreateWalletUseCase`; a API e o consumer rejeitam com 400 `KIND_NOT_ALLOWED`.

---

## 8. Regras de negócio e interpretações adotadas

| Kind | Saldo | Ledger | Regras |
|---|---|---|---|
| BET | −amount | DEBIT | `INSUFFICIENT_FUNDS` se saldo < amount |
| WIN | +amount | CREDIT | referência opcional; se informada, deve ser BET da mesma rodada |
| LOSS | — | nenhum | `PROCESSED`, publica `WagerTransactionProcessed`, não publica `WalletBalanceChanged` |
| REFUND | +amount | CREDIT | referência obrigatória, só `BET` `PROCESSED`, uma vez |
| ROLLBACK | inverso | invertido | referência obrigatória: `BET`→CREDIT, `WIN`/`REFUND`→DEBIT, uma vez |

Interpretações:
1. "Uma vez por tipo" foi endurecido para **uma reversão por referência, qualquer que seja o tipo**: uma BET já revertida por REFUND não pode receber ROLLBACK (e vice-versa) → `ALREADY_REVERSED`. Evita crédito duplo. Garantido no schema por `UNIQUE (reference_transaction_id) WHERE status = 'PROCESSED' AND kind IN ('REFUND','ROLLBACK')`. Reverter a própria reversão (ROLLBACK de um REFUND) continua permitido — é outra referência.
2. `amount` de LOSS deve ser `"0.00"` ou igual ao valor apostado? Aceitamos qualquer valor ≥ 0 e **não movemos saldo**; o valor é só registro.
3. Referência existente mas `REJECTED`/`FAILED` → `REFERENCE_NOT_PROCESSED` (terminal). Referência em `PENDING_REFERENCE` → a dependente também fica `PENDING_REFERENCE`.
4. ROLLBACK que deixaria saldo negativo → `REVERSAL_INSUFFICIENT_FUNDS` (distinto de `INSUFFICIENT_FUNDS`).
5. Wallet inexistente → 422 `WALLET_NOT_FOUND` **sem persistir** (não há wallet para associar) e **sem reservar a key**: se a wallet for criada depois, o mesmo pedido é aplicado. No SQS: ack + log `warn` + métrica `wallet_not_found_total` (ADR-004, ADR-011).
6. WIN/LOSS **com** `referenceExternalTransactionId` cuja BET ainda não chegou → `PENDING_REFERENCE` (mesma regra das reversões). Sem referência informada, WIN/LOSS são processados direto.
7. **BET com resultado não volta** (ADR-007 R1, decisão do arquiteto no G8: "rejeitar qualquer liquidação depois da primeira na mesma BET"): REFUND/ROLLBACK de uma BET que tem WIN/LOSS `PROCESSED` ainda não desfeito por ROLLBACK → `REFERENCE_ALREADY_SETTLED`, sem ledger nem saldo. BET → WIN → ROLLBACK(WIN) → REFUND é aceito; BET → LOSS não volta mais (LOSS não tem ROLLBACK). A checagem roda sob o lock da wallet (resultado e reversão da mesma BET são da mesma wallet); não há índice no schema para ela.
8. **Um resultado por BET** (ADR-014, decisão do arquiteto no G8): o segundo WIN/LOSS que referencia a mesma BET → `REFERENCE_ALREADY_SETTLED`; WIN/LOSS de uma BET já revertida → `ALREADY_REVERSED`. Índice único parcial `uq_tx_single_settlement` (migration 0003). WIN sem referência não entra na regra.
9. **Dono da wallet** (ADR-006, decisão do arquiteto no G8): o primeiro provider que operar a wallet vira o dono (`wallets.owner_provider_id`, imutável); outro provider recebe `WALLET_NOT_FOUND`, igual a uma wallet inexistente.
10. `WALLET_NOT_FOUND` (wallet inexistente ou de outro provider) **não publica** `WagerTransactionRejected`: não há transação gravada para rejeitar nem wallet para o agregado do evento (ADR-004 Decision 7; conformidade D-03).
11. **A primeira referência recebida vence nos dois caminhos** (ADR-009, G8): uma operação nova sobre uma referência já resolvida decide antes as pendentes mais antigas da mesma referência.

### 8.1 Taxonomia de `failureCode`

Fonte da verdade: [ADR-010](docs/adrs/ADR-010-error-contract.md). Resumo:

| Código | Tipo | Provedor deve |
|---|---|---|
| `VALIDATION_ERROR`, `INVALID_MONEY`, `KIND_NOT_ALLOWED`, `IDEMPOTENCY_KEY_REQUIRED` | payload | corrigir e reenviar |
| `IDEMPOTENCY_CONFLICT` | conflito | não reenviar; investigar |
| `INSUFFICIENT_FUNDS` | negócio | desistir |
| `REVERSAL_INSUFFICIENT_FUNDS` | negócio | escalar para operação |
| `CURRENCY_MISMATCH`, `PLAYER_WALLET_MISMATCH`, `WALLET_NOT_FOUND` | negócio | corrigir payload |
| `REFERENCE_NOT_FOUND` (após TTL), `REFERENCE_MISMATCH`, `REFERENCE_KIND_NOT_ALLOWED`, `REFERENCE_NOT_PROCESSED`, `AMOUNT_MISMATCH`, `ALREADY_REVERSED`, `REFERENCE_ALREADY_SETTLED` | negócio (referência) | desistir ou corrigir |
| `BALANCE_LIMIT_EXCEEDED` | limite do sistema (teto de `numeric(20,2)`) | escalar para operação |
| `TRANSIENT_UNAVAILABLE`, `LOCK_TIMEOUT` | infra transitória | reenviar com backoff |
| `INTERNAL_INVARIANT_VIOLATION` | infra permanente (`FAILED`) | escalar |

---

## 9. Referências fora de ordem

Decisão: [ADR-009](docs/adrs/ADR-009-pending-reference-retry.md).

- Referência ausente → `PENDING_REFERENCE`, `next_attempt_at = now + 1 s`, evento `WagerTransactionPendingReference`.
- `PendingReferenceWorker` (todas as instâncias): *claim* com `FOR UPDATE SKIP LOCKED` + lease de 30 s; cada item numa transação própria **travando a wallet primeiro** e revalidando status e lease.
- Backoff `min(2^n s, 5 min)`; **12 tentativas ou TTL de 1 h** (o que vier antes) → `REJECTED / REFERENCE_NOT_FOUND` + `WagerTransactionRejected`. Provedores entregam a referência em segundos; 1 h cobre uma indisponibilidade curta sem deixar reversão em aberto indefinidamente.
- Limitação: referência que chega depois do TTL não reverte nada; o provedor reenvia com novo `externalTransactionId`.

---

## 10. Mensageria

### Consumer (`wager-transactions.fifo`)
Decisão: [ADR-011](docs/adrs/ADR-011-sqs-consumer.md).
- Long polling, `VisibilityTimeout = 30s`, `MessageGroupId = walletId` (ordenação é **otimização**), `MessageDeduplicationId = messageId`. Inbox com `consumerName` por provider (`wager-transactions-consumer:<providerId>`, G8): dois providers podem repetir o mesmo `messageId`.
- Usa **o mesmo use case** do HTTP; inbox na mesma transação SQL, **sob o lock da wallet**, com hash de envelope (ADR-004). `ack` (`DeleteMessage`) **somente após o commit**.
- Negócio (incl. `WALLET_NOT_FOUND`) → ack · transitório → `ChangeMessageVisibility` com backoff · permanente (JSON/schema inválido, `OPENING`, conflito de idempotência, `FAILED`) → `SendMessage` à DLQ e `DeleteMessage` só após o envio confirmado.
- Redrive `maxReceiveCount = 5` → DLQ como rede de segurança.
- **G8:** com o banco fora, o consumer para de receber até um `select 1` passar (não gasta as 5 tentativas); depois de um retry no grupo, as seguintes do lote voltam junto (ordem FIFO); heartbeat estende a visibilidade das mensagens do lote que ainda não terminaram (`chaos-consumer.test.ts`, `consumer-heartbeat.test.ts`).
- `SIGTERM`: para o polling, aguarda até 20 s; o que não terminar recebe `ChangeMessageVisibility(0)` (`shutdown.test.ts`).

### Transactional Outbox
Decisão: [ADR-005](docs/adrs/ADR-005-outbox-skip-locked.md).
- Eventos gravados em `outbox_messages` **na mesma transação** da alteração financeira (restrição 4).
- `OutboxPublisher` (todas as instâncias, pool dedicado): transação curta com timeouts próprios, `LIMIT 10 FOR UPDATE SKIP LOCKED`, **uma** `SendMessageBatch` para `wagering-events.fifo` (`MessageDeduplicationId = eventId`), `published_at` **por entrada confirmada**, `scheduleRetry()` para entradas falhas ou resultado ambíguo.
- Publishers concorrentes nunca pegam a mesma linha. Crash depois de publicar e antes do commit → republicação com o mesmo `eventId` (at-least-once); consumidores deduplicam por `eventId`.
- Trade-off: a transação fica aberta durante uma chamada ao SQS (lote de 10, timeout de 5 s). Evolução: lease (`locked_until`) com publicação fora da transação se `outbox_lag_seconds` p95 > 5 s.
- **Vazão medida:** no G7 (`test/load/REPORT.md`), ≈ 40 eventos/s por instância (lote de 10 + 200 ms entre ciclos mesmo com lote cheio), lag de até 351 s. No G8, com os passos 1 e 2 da [ADR-012](docs/adrs/ADR-012-outbox-throughput.md) (sem espera com lote cheio; índice parcial `ix_outbox_pending`), a drenagem depois da carga subiu para ≈ 1 235 eventos/s com 1 instância e ≈ 2 530 com 3, e o claim lê 10 linhas pelo índice (0,09 ms com 15 707 pendentes). Com o passo 3 (G9: 3 laços concorrentes por instância), o lag máximo sob carga contínua caiu para 1,6 s (3 instâncias) e 0,2 s (1 instância).

### Shutdown gracioso

No `SIGTERM`, o NestJS chama `beforeApplicationShutdown` do host dos workers, que para cada worker em ordem e só então fecha pools e clientes:
- **Consumer:** como acima (carência de até 20 s, depois devolve a visibilidade).
- **OutboxPublisher e PendingReferenceWorker:** param de iniciar ciclos e esperam o ciclo em andamento terminar (a transação dele faz commit ou rollback). Nada fica pela metade: linha de outbox não marcada volta a ser elegível pelo `SKIP LOCKED` em outra instância, e pendência com lease volta quando o lease de 30 s expira.
- Um `SIGKILL` (sem shutdown) tem o mesmo resultado por construção, só que mais lento: é o que C5 e C8 provam.

### Cenários de falha

Os cenários do enunciado (§3) e o que acontece em cada um:

| Falha | O que acontece | Prova |
|---|---|---|
| Mesma operação chega várias vezes (HTTP, SQS ou os dois) | a 2ª espera o lock da wallet e vira replay; nunca há 2º lançamento | C1 (50× em paralelo), `consumer-inbox.test.ts` |
| Operação dependente antes da referência | `PENDING_REFERENCE` (202), worker aplica quando a referência chega | C7, `pending-worker.test.ts` |
| Várias instâncias na mesma wallet | `FOR UPDATE` serializa; saldo nunca negativo | C2, C4 (3 processos) |
| Processo morre **antes** do commit | rollback; a mensagem reaparece pela visibilidade e é processada uma vez | C8 |
| Processo morre **depois** do commit e antes do ack | a mensagem reaparece; a inbox detecta a duplicata | C5 |
| Publisher morre depois de publicar e antes de marcar | outra instância republica com o mesmo `eventId` (at-least-once) | C6, `fault-injection.test.ts` |
| PostgreSQL fora | HTTP 503 `retryable`; consumer pausa sem gastar tentativas; health `ready` 503 | `chaos-consumer.test.ts`, `health-timeout.test.ts` |
| Partição de rede no meio da transação | servidor solta o lock em ~3 s; request termina em 503 | `chaos-connection.test.ts` |
| SQS fora | outbox agenda retry (`attempts`, `last_error`) e nada se perde; health `ready` 503 | `outbox-publisher.test.ts` |
| Mensagem inválida ou envenenada | DLQ explícita (permanente) ou redrive após 5 recebimentos | `consumer-errors.test.ts` |
| Reinício de todas as instâncias | fila e outbox drenam, cada mensagem aplicada uma vez | C8 |
| Wallet disputada esgotando o pool | portão por wallet; as outras wallets seguem | `chaos-pool.test.ts` |

---

## 11. Autenticação (Keycloak)

- Realm `wagering` importado de `infra/keycloak/realm.json` no boot do container.
- Clients **provider-a / provider-b**: `client_credentials`, role `provider`, claim `provider_id` via *hardcoded claim mapper*.
- Client **operator-cli**: role `operator`.
- `AuthGuard` global depende da porta `TokenVerifierPort`; implementação `KeycloakTokenVerifier` valida assinatura via JWKS (cache local), `iss`, `aud`, `exp`.

| Endpoint | Papel |
|---|---|
| `POST /wagering/transactions` | `provider` — e `token.provider_id` **deve** igualar `body.providerId` (senão 403) |
| `GET /providers/:providerId/...` | `provider` (só o próprio) ou `operator` |
| `GET /wagering/transactions/:id` | `operator`, ou `provider` **dono** da transação (outro provider → 404) |
| `POST /wallets`, `POST /wallets/:id/reconciliation` | `operator` |
| `GET /wallets/:id`, `GET /wallets/:id/ledger` | `operator` |
| `/health/*`, `/metrics` | aberto |

Mensagens da fila são canal interno confiável (README §2), mas o `providerId` da mensagem passa pelas mesmas validações de domínio e é logado; autenticação por mensagem é limitação documentada (ADR-011).

---

## 12. Mapeamento HTTP

Decisão completa em [ADR-010](docs/adrs/ADR-010-error-contract.md) (tabela por estado) e contrato em [`spec/03-api.md`](docs/spec/03-api.md). Resumo:

| Situação | Status |
|---|---|
| Processada nova / replay | **201 / 200** |
| Aceita, aguardando referência (nova ou replay ainda pendente) | **202** |
| Rejeitada por regra de negócio (nova **ou** replay) · `WALLET_NOT_FOUND` | **422** |
| Payload inválido | **400** |
| Conflito de idempotência / wallet duplicada | **409** |
| Não autenticado / proibido | **401 / 403** |
| Recurso inexistente (GET) | **404** |
| `FAILED` (`INTERNAL_INVARIANT_VIOLATION`) | **500**, `retryable:false` |
| Falha transitória | **503** + `Retry-After` |

Regra: **status HTTP decide se pode reenviar**; o `failureCode` diz por quê. Todo erro tem `retryable` explícito.

Detalhes do envelope (G3):
- 404 usa `code: "NOT_FOUND"`; erro inesperado sem classificação sai como 500 `INTERNAL_INVARIANT_VIOLATION`.
- Auth (G5): 401 `UNAUTHENTICATED` com `WWW-Authenticate: Bearer`; 403 `FORBIDDEN`; chaves do Keycloak inacessíveis → 503 `TRANSIENT_UNAVAILABLE` (o provider reenvia, não descarta).
- 500 `FAILED` devolve `{ error: { code, message, retryable: false, correlationId }, transactionId, idempotentReplay }`: a transação fica gravada e auditável pelo `transactionId`.
- 503 também cobre espera por conexão do pool (`acquireTimeout`); o provedor reenvia com a mesma `Idempotency-Key` e recebe replay.

---

## 13. Reconciliação

`POST /wallets/:id/reconciliation` lê (sem lock, snapshot `REPEATABLE READ`) o saldo materializado e recalcula pelo ledger: `Σ CREDIT − Σ DEBIT`; também verifica a cadeia `entry[n].balance_before == entry[n-1].balance_after`. Divergência **não é corrigida**: log `level=error`, métrica `reconciliation_mismatch_total`, `consistent:false` na resposta (200). `difference = storedBalance − calculatedBalance`; `consistent` exige diferença zero **e** cadeia íntegra (spec/03).

---

## 14. Observabilidade

- Logs JSON com `correlationId` (header `X-Correlation-Id`, ou `messageId` na fila, ou gerado), `messageId`, `transactionId`, `walletId`, `providerId`. Valores e payloads completos **não** são logados.
- Métricas: lista completa em [`design/03-observability.md`](docs/design/03-observability.md) (fonte única). Cobrem o mínimo do README §12: transações por status, duplicatas (`idempotent_replays_total`, `inbox_duplicates_total`), retries, DLQ, conflitos de lock (`wallet_lock_wait_seconds`, `wallet_lock_timeouts_total`), outbox lag e latência.
- `/health/live` (processo) e `/health/ready` (`SELECT 1` + `GetQueueAttributes`).

---

## 15. Testes

- `bun test` como runner; integração e concorrência contra **PostgreSQL, LocalStack e Keycloak reais** (`docker-compose.test.yml`, ADR-008). Suíte completa: `bun run test` (preload do env de teste + `--timeout 60000`; `bun test` puro não carrega o preload).
- Números no fim do G9: 639 testes (470 unitários, 160 de integração em 30 arquivos, 9 de concorrência cobrindo C1–C8), em `docs/reviews/2026-11-28-evidencia-g9.md`.
- Multi-instância: os testes sobem **3 processos** da aplicação com `Bun.spawn` em portas distintas (C4, C8, carga).
- Crash: *fault injection* por env (`FAULT_INJECT=crash_after_commit_before_ack`, `crash_after_publish_before_mark`) → `SIGKILL` no ponto exato.
- Todo teste de integração e concorrência termina em `assertLedgerConsistent` (`wallet.balance == saldo reconstruído pelo ledger`, cadeia e versões).
- Carga: `bun run test:load` (`test/load/`), 3 cenários (distribuído, hot wallet, 1 instância), laço fechado, só HTTP; invalida a rodada se ledger, reconciliação ou idempotência falharem. Relatório em [`test/load/REPORT.md`](test/load/REPORT.md).
- Demonstração: `bun run smoke` contra o compose de dev com 3 réplicas.

---

## 16. Limitações conhecidas

- Hot wallet limitada pela serialização do lock: ≈ 134 ops/s numa wallet no ambiente da carga (G9; ADR-013).
- **Outbox:** com a ADR-012 completa, o lag máximo medido sob carga é ≤ 1,6 s (era 351–783 s no G7), no ambiente de 4 vCPU compartilhadas. A ordem de publicação por agregado continua aproximada (ADR-005 R2).
- Teste de carga só pela entrada HTTP, em laço fechado (cauda subestimada por *coordinated omission*) e com gerador, app e infraestrutura dividindo 4 vCPU; números servem para comparar cenários, não para dimensionar produção.
- *Suggest* das ADRs que ficaram sem implementar: fast path de replay sem lock (ADR-001 R4 a), pools separados para HTTP/consumer/worker (só o health e o publisher têm pool próprio; o portão por wallet cobre o caso da wallet disputada), limite de tentativas da outbox (ADR-005 R5), versão do algoritmo de `payloadHash` (ADR-004).
- UUIDs não são normalizados antes do `payloadHash` (ADR-004 R5): `walletId` em maiúsculas é aceito e vira `PLAYER_WALLET_MISMATCH`.
- Outbox at-least-once: consumidores precisam deduplicar por `eventId`.
- Reversão parcial fora de escopo.
- A regra "BET com resultado não volta" (interpretação 7) não tem constraint no schema, só a checagem sob o lock da wallet.
- Dono da wallet = primeiro provider que operar (interpretação 9): um player que joga em dois providers precisa de uma wallet por provider, e como a wallet é única por `playerId + currency`, o segundo provider não consegue operar esse player nessa moeda.
- `/metrics` é público na mesma porta da API (revisão A B4): não expõe dinheiro, ids nem `providerId` (labels são `kind`, `status`, `source`, `reason`), mas mostra volume e taxa de rejeição; em produção ficaria numa porta interna.
- O portão por wallet é por instância: com N instâncias, uma wallet disputada ainda ocupa até N conexões (uma por instância) esperando o `FOR UPDATE`.
- Ledger de partida simples (não double-entry).
- Referência que chega após o TTL não é reconciliada automaticamente.
- Keycloak em `start-dev` (sem TLS) — apenas ambiente local.
- Fila de entrada sem autenticação por mensagem (canal interno confiável, ADR-011).
- Outbox sem limite de tentativas: evento que nunca publica fica visível em `outbox_lag_seconds`/`outbox_publish_failures_total`, sem DLQ própria (ADR-005).
- Ordem de eventos por agregado é aproximada; consumidores usam `walletVersion` e deduplicam por `eventId`.
- `sqs_dlq_messages_total` conta só o envio explícito à DLQ; mensagens movidas pela redrive policy (transitório até `maxReceiveCount`) não são vistas pela app. Diagnóstico: `ApproximateNumberOfMessages` da DLQ (plano do G6, D9).
- Instância só de workers (`HTTP_ENABLED=false`) não expõe `/metrics`; em dev e nos testes toda instância tem HTTP (plano do G6, D11).
- Métricas por processo: cada instância expõe as suas; agregação é papel do Prometheus (não incluído no compose).
