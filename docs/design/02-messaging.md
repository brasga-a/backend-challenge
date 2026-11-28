# Design 02 — Consumer SQS, Outbox e ciclo de vida

## SqsWagerConsumer

```
while running:
  msgs = ReceiveMessage(MaxNumberOfMessages=10, WaitTimeSeconds=20,
                        AttributeNames=[ApproximateReceiveCount])
  processa cada grupo (MessageGroupId) sequencialmente; grupos diferentes em paralelo (limite N=8)

handle(msg):
  parse JSON + schema            → falha: PERMANENT
  data.kind == OPENING           → PERMANENT
  result = ProcessWagerTransactionUseCase.execute({ ..., inbox: {consumerName, messageId, payloadHash} })
     ok / replay / REJECTED      → DeleteMessage (ack)
     IdempotencyConflict         → PERMANENT
     WalletNotFound              → ack (resultado de negócio, determinístico) + métrica
     TransientError              → TRANSIENT
  PERMANENT  → SendMessage(DLQ, body, attrs{errorCode}) ; DeleteMessage ; métrica dlq
  TRANSIENT  → ChangeMessageVisibility(min(2^receiveCount, 60) s) ; métrica retry
               (redrive maxReceiveCount=5 manda à DLQ se nunca se resolver)
```

`consumerName = 'wager-transactions-consumer'`. O `payloadHash` da inbox é o mesmo hash de negócio.

### Shutdown (SIGTERM / SIGINT)

1. `running = false` (para de chamar `ReceiveMessage`; long poll em curso é abortado via `AbortController`).
2. Aguarda mensagens em processamento até `SHUTDOWN_GRACE_MS = 20000`.
3. As que não terminaram: `ChangeMessageVisibility(0)` → voltam imediatamente.
4. Para OutboxPublisher e PendingReferenceWorker (terminam o lote atual), fecha HTTP (`app.close()`), fecha ORM.

NestJS: `app.enableShutdownHooks()` + `OnApplicationShutdown` nos workers.

## OutboxPublisher

```
loop (intervalo 200 ms quando achou trabalho, 1 s quando vazio):
  em.transactional:
    rows = SELECT * FROM outbox_messages
           WHERE published_at IS NULL AND next_attempt_at <= now()
           ORDER BY occurred_at LIMIT 50 FOR UPDATE SKIP LOCKED
    se vazio → return
    resp = SendMessageBatch (até 10 por chamada; MessageGroupId=aggregateId; DedupId=eventId)
    sucesso → published_at = now()
    falha   → OutboxMessage.scheduleRetry(now)  (attempts++, next = now + min(2^attempts, 300) s, last_error)
  métricas: outbox_lag_seconds = now - min(occurred_at) WHERE published_at IS NULL
```

## PendingReferenceWorker

Ver `design/01-use-cases.md` → ResolvePendingReferenceUseCase. Intervalo 1 s, lote 20.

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

`postgres:16`, `localstack/localstack` (SERVICES=sqs, init script `infra/localstack/init-sqs.sh` cria as 3 filas + redrive), `keycloak`, `app` (escalável: `docker compose up --scale app=3`). Healthchecks em todos; `app` depende de `service_healthy`.
