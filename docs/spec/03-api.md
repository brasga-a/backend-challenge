# Spec 03 — Contrato HTTP

Todas as respostas são JSON. Dinheiro sempre `{ "amount": "25.00", "currency": "BRL" }`.
Header opcional `X-Correlation-Id` (propagado; gerado se ausente, devolvido na resposta).

## Envelope de erro (todos os endpoints)

```json
{ "error": { "code": "IDEMPOTENCY_CONFLICT", "message": "…", "retryable": false, "correlationId": "…" } }
```

## Tabela de status (consistente em todos os endpoints)

| Situação | Status | `retryable` |
|---|---|---|
| criado / processado novo | 201 | — |
| replay idempotente / leitura | 200 | — |
| aceito, aguardando referência | 202 | — |
| payload inválido, header ausente | 400 | false |
| sem token / token inválido | 401 | false |
| papel insuficiente, `providerId` ≠ token | 403 | false |
| recurso não encontrado (GET) | 404 | false |
| conflito (idempotência, wallet duplicada) | 409 | false |
| rejeição de negócio | 422 | false |
| falha transitória (DB, SQS, lock timeout) | 503 + `Retry-After: 1` | true |

## POST /wallets — `operator`

Request `{ playerId: uuid, initialBalance: Money }` (moeda define a wallet; amount ≥ 0).
201 `{ id, playerId, balance, version }` · 409 `WALLET_ALREADY_EXISTS` · 400.

## GET /wallets/:walletId — `operator|provider`
200 `{ id, playerId, balance, version, createdAt, updatedAt }` · 404.

## GET /wallets/:walletId/ledger?cursor=&limit=50 — `operator|provider`
200 `{ items: LedgerEntryDto[], nextCursor: string|null }`. Ordem: mais recente primeiro. Cursor opaco (base64url).

## POST /wagering/transactions — `provider`

Headers: `Idempotency-Key` (obrigatório, 1..200 chars).
Body:

```json
{
  "providerId": "provider-a", "externalTransactionId": "transaction-123",
  "playerId": "uuid", "walletId": "uuid", "roundId": "round-987", "gameId": "fortune-chimp",
  "kind": "BET|WIN|LOSS|REFUND|ROLLBACK",
  "money": { "amount": "25.00", "currency": "BRL" },
  "referenceExternalTransactionId": "opcional; obrigatório p/ REFUND e ROLLBACK"
}
```

Resposta (201/200/202/422):

```json
{
  "transactionId": "uuid", "status": "PROCESSED|PENDING_REFERENCE|REJECTED",
  "failureCode": null, "balance": { "amount": "975.00", "currency": "BRL" },
  "idempotentReplay": false
}
```

`balance` = saldo observado no momento da decisão (replay devolve o mesmo valor, não o saldo atual).
Validação com schema (zod ou class-validator) **antes** do use case; campos desconhecidos rejeitados.

## GET /wagering/transactions/:transactionId — `operator|provider`
## GET /providers/:providerId/wagering/transactions/:externalTransactionId — `provider (próprio)|operator`
200 `WagerTransactionDto` (todos os campos, incluindo `status`, `failureCode`, `referenceTransactionId`, `attempts`, `processedAt`) · 404.

## POST /wallets/:walletId/reconciliation — `operator`
200 conforme README §9 (+ `chainConsistent: boolean`).

## GET /health/live · GET /health/ready · GET /metrics — abertos
`ready` 503 se PostgreSQL ou SQS inacessíveis, com detalhe por dependência.
