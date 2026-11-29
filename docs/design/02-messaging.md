# Design 02 — Consumer SQS, Outbox e ciclo de vida

## SqsWagerConsumer

Decisão: [ADR-011](../adrs/ADR-011-sqs-consumer.md) (tabela de destino por caso). Em conflito, a ADR vence.

```
while running:
  msgs = ReceiveMessage(MaxNumberOfMessages=10, WaitTimeSeconds=20,
                        AttributeNames=[ApproximateReceiveCount])
  processa cada grupo (MessageGroupId) sequencialmente; grupos diferentes em paralelo (limite N=8)

handle(msg):
  parse JSON + schema            → falha: PERMANENT(VALIDATION_ERROR)
  data.kind == OPENING           → PERMANENT(KIND_NOT_ALLOWED)
  result = ProcessWagerTransactionUseCase.execute({ ..., inbox: {consumerName, messageId} })
     ok / replay / REJECTED / PENDING_REFERENCE → DeleteMessage (ack)
     WalletNotFound              → DeleteMessage + log warn + wallet_not_found_total{source="sqs"}
     IdempotencyConflict         → PERMANENT(IDEMPOTENCY_CONFLICT)
     FAILED                      → PERMANENT(INTERNAL_INVARIANT_VIOLATION)
     TransientError              → TRANSIENT
  PERMANENT  → SendMessage(DLQ, body, MessageGroupId=original, DedupId=messageId,
                           attrs{errorCode, originalMessageId, receiveCount})
               confirmado → DeleteMessage ; métrica sqs_dlq_messages_total{reason}
               falhou     → não deleta (volta pela visibilidade; redrive cobre)
  TRANSIENT  → ChangeMessageVisibility(min(2^receiveCount, 60) s) ; sqs_retries_total{reason}
               (redrive maxReceiveCount=5 manda à DLQ se nunca se resolver)
```

`consumerName = 'wager-transactions-consumer'`. O `payload_hash` da inbox é o **hash de envelope** (`idempotencyKey` + campos de negócio), não o hash de negócio da tx (ADR-004).

### Shutdown (SIGTERM / SIGINT)

1. `running = false` (para de chamar `ReceiveMessage`; long poll em curso é abortado via `AbortController`).
2. Aguarda mensagens em processamento até `SHUTDOWN_GRACE_MS = 20000`.
3. As que não terminaram: `ChangeMessageVisibility(0)` → voltam imediatamente.
4. Para OutboxPublisher e PendingReferenceWorker (terminam o lote atual), fecha HTTP (`app.close()`), fecha ORM.

NestJS: `app.enableShutdownHooks()` + `OnApplicationShutdown` nos workers.

## OutboxPublisher

Decisão: [ADR-005](../adrs/ADR-005-outbox-skip-locked.md). Pool de conexões pequeno e dedicado; cliente SQS com `maxAttempts = 1`, `requestTimeout = 5 s`.

```
loop (sem espera depois de lote cheio e todo publicado, ADR-012; 200 ms depois de lote incompleto ou com falha; 1 s quando vazio):
  em.transactional:
    SET LOCAL statement_timeout = '10s'; SET LOCAL idle_in_transaction_session_timeout = '10s';
    rows = SELECT * FROM outbox_messages
           WHERE published_at IS NULL AND next_attempt_at <= now()
           ORDER BY occurred_at LIMIT 10 FOR UPDATE SKIP LOCKED
    se vazio → return
    try:
      resp = SendMessageBatch(rows)            // 1 chamada; MessageGroupId=aggregateId; DedupId=eventId
      para cada entrada:
        Successful → published_at = now()
        Failed     → OutboxMessage.scheduleRetry(now, `${Code}: ${Message}`)
    catch (timeout/rede):                       // resultado ambíguo
      todas as rows → scheduleRetry(now, erro)  // republica com o mesmo eventId
  métricas: outbox_publish_failures_total (por entrada falha)
gauge (intervalo próprio de 5 s, fora do loop):
  outbox_lag_seconds = now - min(occurred_at) WHERE published_at IS NULL
  outbox_pending_messages = count(*) WHERE published_at IS NULL
```

`FAULT_INJECT=crash_after_publish_before_mark` mata o processo entre o `SendMessageBatch` e o commit, para provar a duplicata segura.

## PendingReferenceWorker

Decisão: [ADR-009](../adrs/ADR-009-pending-reference-retry.md); algoritmo em `design/01-use-cases.md` → ResolvePendingReferenceUseCase. Intervalo 1 s, lote 20, lease 30 s.

## Processos e flags

Um único binário; papéis ligados por env para os testes multi-instância:

| Env | Default | Efeito |
|---|---|---|
| `HTTP_ENABLED` | true | sobe API |
| `CONSUMER_ENABLED` | true | sobe SqsWagerConsumer |
| `OUTBOX_ENABLED` | true | sobe OutboxPublisher |
| `PENDING_WORKER_ENABLED` | true | sobe PendingReferenceWorker |
| `FAULT_INJECT` | vazio | `crash_after_commit_before_ack`, `crash_after_publish_before_mark`, `fail_before_commit` (só em `NODE_ENV=test`) |

## Infra local (docker-compose)

`docker-compose.yml` (dev): `postgres:16.x-alpine`, `localstack/localstack:<versão fixa>` (SERVICES=sqs, init script `infra/localstack/init-sqs.sh` cria as 3 filas + redrive), `quay.io/keycloak/keycloak:26.x`, `app` (escalável: `docker compose up --scale app=3`). Todas as imagens com **tag de patch fixa** (ADR-008 R6). Healthchecks em todos; `app` depende de `service_healthy`.

Testes usam o `docker-compose.test.yml` separado, só com infraestrutura (ADR-008).
