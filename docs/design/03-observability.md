# Design 03 — Observabilidade

## Logs (pino, JSON)

- Contexto via `AsyncLocalStorage`: `correlationId`, `messageId`, `transactionId`, `walletId`, `providerId`, `instanceId`.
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
| `wager_processing_duration_seconds` | histogram | `source`, `status` |
| `outbox_lag_seconds` | gauge | — |
| `outbox_pending_messages` | gauge | — |
| `outbox_publish_failures_total` | counter | — |
| `pending_reference_transactions` | gauge | — |
| `reconciliation_mismatch_total` | counter | — |

`wallet_lock_wait_seconds`: medir o tempo do `SELECT … FOR UPDATE`. `wallet_lock_hold_seconds`: do lock até o commit (ADR-001 R2). Gauges de outbox calculados em intervalo próprio de 5 s (ADR-005).

Esta tabela é a lista única de métricas; ARCHITECTURE §14 aponta para cá.

## Health

- `/health/live`: 200 sempre que o event loop responde.
- `/health/ready`: `SELECT 1` (timeout 1 s) + `GetQueueAttributes` na fila de entrada (timeout 1 s). 503 com `{ postgres: 'down', sqs: 'up' }` se algo falhar.
