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
| rejeição de negócio (nova ou replay), `WALLET_NOT_FOUND` | 422 | false |
| transação `FAILED` (`INTERNAL_INVARIANT_VIOLATION`) | 500 | false |
| falha transitória (DB, SQS, lock timeout) | 503 + `Retry-After: 1` | true |

## POST /wallets — `operator`

Request `{ playerId: uuid, initialBalance: Money }` (moeda define a wallet; amount ≥ 0).
201 `{ id, playerId, balance, version }` · 409 `WALLET_ALREADY_EXISTS` · 400.

## GET /wallets/:walletId — `operator`
200 `{ id, playerId, balance, version, createdAt, updatedAt }` · 404.

## GET /wallets/:walletId/ledger?cursor=&limit=50 — `operator`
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

`balance` = saldo observado no momento da decisão (replay devolve o valor persistido, não o saldo atual), sempre na **moeda da wallet**; `null` em `PENDING_REFERENCE`.

**Status por estado e replay:** tabela da [ADR-010 §2](../adrs/ADR-010-error-contract.md). Em resumo: PROCESSED 201 → replay 200; REJECTED 422 → replay 422 (`idempotentReplay:true`); PENDING_REFERENCE 202 → replay 202 enquanto pendente, depois 200/422 conforme o estado resolvido; FAILED 500; `WALLET_NOT_FOUND` 422 com envelope de erro, sem `transactionId` e sem reservar a key.
Validação com schema (zod ou class-validator) **antes** do use case; campos desconhecidos rejeitados.

## GET /wagering/transactions/:transactionId — `operator|provider (dono)`
Provider só vê transações com `provider_id` igual ao do token; de outro provider → **404** (não confirma existência — ADR-006).
## GET /providers/:providerId/wagering/transactions/:externalTransactionId — `provider (próprio)|operator`
200 `WagerTransactionDto` (todos os campos, incluindo `status`, `failureCode`, `referenceTransactionId`, `attempts`, `processedAt`) · 404.

## POST /wallets/:walletId/reconciliation — `operator`
200 conforme README §9 (+ `chainConsistent: boolean`). Plano do G6, D13–D14:
- `difference = storedBalance − calculatedBalance` (positivo = saldo gravado acima do ledger).
- `consistent = (difference == 0) ∧ chainConsistent`; `chainConsistent` = 1º `balance_before` 0, cadeia `balance_before == balance_after` anterior, versões contíguas a partir de 1 (OPENING) ou 2 (aberta com 0) e última versão = `wallet.version`.
- Divergência é **200** com `consistent:false` (resultado, não erro); wallet inexistente 404; id inválido 400; corpo ignorado.
- Agregado fora de `numeric(20,2)` → `calculatedBalance: null`, `difference: null`, `reason: "AGGREGATE_OUT_OF_RANGE"`.

## GET /health/live · GET /health/ready · GET /metrics — abertos
`ready` 503 se PostgreSQL ou SQS inacessíveis, com detalhe por dependência.
