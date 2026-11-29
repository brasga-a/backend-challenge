# Design 03 — Observabilidade

## Logs (pino, JSON)

- Contexto via `AsyncLocalStorage`: `correlationId`, `messageId`, `transactionId`, `walletId`, `providerId`, `instanceId` (env `INSTANCE_ID`, padrão `<hostname>-<pid>`; plano do G6, D4).
- `correlationId`: header `X-Correlation-Id` → senão `messageId` (SQS) → senão uuid v7. Propagado para eventos (`correlationId`) e `causationId` (messageId ou requestId).
- **Proibido logar**: corpo completo de request/mensagem, valores monetários, tokens, headers `Authorization`. Redação configurada no pino (`redact`).
- Níveis: `info` decisão final da transação (status, failureCode, kind, replay); `warn` retry/lock timeout/DLQ; `error` divergência de reconciliação, violação de invariante.

## Métricas (`prom-client`, `GET /metrics`)

| Métrica | Tipo | Labels |
|---|---|---|
| `wager_transactions_total` | counter | `kind`, `status`, `source` (http/sqs/worker) |
| `idempotent_replays_total` | counter | `source` |
| `idempotency_conflicts_total` | counter | `source` |
| `inbox_duplicates_total` | counter | — |
| `sqs_retries_total` | counter | `reason` |
| `sqs_dlq_messages_total` | counter | `reason` |
| `wallet_lock_timeouts_total` | counter | — |
| `wallet_lock_wait_seconds` | histogram | — |
| `wallet_lock_hold_seconds` | histogram | — |
| `wallet_not_found_total` | counter | `source` |
| `idempotency_unique_retry_total` | counter | `constraint` |
| `reversal_unique_violation_total` | counter | — |
| `settlement_unique_violation_total` | counter | — (G8: 23505 em `uq_tx_single_settlement`, ADR-014) |
| `wager_processing_duration_seconds` | histogram | `source`, `status` |
| `outbox_lag_seconds` | gauge | — |
| `outbox_pending_messages` | gauge | — |
| `outbox_publish_failures_total` | counter | — |
| `pending_reference_transactions` | gauge | — |
| `reconciliation_mismatch_total` | counter | — |

`wallet_lock_wait_seconds`: medir o tempo do `SELECT … FOR UPDATE`. `wallet_lock_hold_seconds`: do lock até o commit (ADR-001 R2). Gauges de outbox calculados em intervalo próprio de 5 s (ADR-005).

Esta tabela é a lista única de métricas; ARCHITECTURE §14 aponta para cá.

Semântica (plano do G6, D5–D10):
- `wager_transactions_total` conta só decisões novas (`idempotentReplay:false`); `status` = status final (`PROCESSED`, `REJECTED`, `PENDING_REFERENCE`, `FAILED`). O worker conta com `source="worker"` quando a pendência sai de `PENDING_REFERENCE`.
- `idempotent_replays_total` conta toda resposta de replay, inclusive pela inbox: `inbox_duplicates_total` é subconjunto de `idempotent_replays_total{source="sqs"}`.
- `wager_processing_duration_seconds{status}`: status da transação, ou o `code` da ADR-010 quando a operação falha (`IDEMPOTENCY_CONFLICT`, `WALLET_NOT_FOUND`, `LOCK_TIMEOUT`, `TRANSIENT_UNAVAILABLE`, `INTERNAL_INVARIANT_VIOLATION`).
- `sqs_retries_total{reason}` = `reason` do `classifyConsumerOutcome`; `sqs_dlq_messages_total{reason}` = `errorCode` do envio **explícito** à DLQ (a redrive policy não é visível para a app).
- Gauges de outbox e de pendências: só nas instâncias com `OUTBOX_ENABLED` / `PENDING_WORKER_ENABLED`; o valor é global (use `max()` entre instâncias).
- Baldes: lock `[0.001 … 5]` s; processamento `[0.005 … 10]` s. Sem métricas padrão do processo.

## Health

- `/health/live`: 200 sempre que o event loop responde.
- `/health/ready`: `SELECT 1` (timeout 1 s) + `GetQueueAttributes` na fila de entrada (timeout 1 s). 503 com `{ postgres: 'down', sqs: 'up' }` se algo falhar.
