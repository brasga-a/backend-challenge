# Spec 04 — Contratos de mensageria

## Filas (criadas pelo init do LocalStack)

| Fila | Tipo | Uso |
|---|---|---|
| `wager-transactions.fifo` | FIFO, `ContentBasedDeduplication=false`, redrive → DLQ `maxReceiveCount=5`, `VisibilityTimeout=30` | entrada |
| `wager-transactions-dlq.fifo` | FIFO | mensagens permanentes / esgotadas |
| `wagering-events.fifo` | FIFO | saída da outbox (eventos de integração) |

## Mensagem de entrada

README §10. `MessageGroupId = data.walletId`, `MessageDeduplicationId = messageId`.
O `messageId` do **corpo** é a chave da inbox (não o `MessageId` do SQS — ele muda por envio).
`data.idempotencyKey` faz o papel do header HTTP.

## Envelope de evento (payload da outbox, corpo publicado)

```json
{
  "eventId": "uuid", "eventType": "WalletBalanceChanged", "version": 1,
  "aggregateId": "walletId ou transactionId", "correlationId": "…", "causationId": "messageId|requestId",
  "occurredAt": "ISO-8601", "data": { … }
}
```

Publicado com `MessageGroupId = aggregateId`, `MessageDeduplicationId = eventId`, atributo `eventType`.

## Eventos (v1)

| eventType | aggregateId | data |
|---|---|---|
| `WagerTransactionProcessed` | transactionId | `{transactionId, providerId, externalTransactionId, walletId, kind, money, referenceTransactionId?, balanceAfter}` |
| `WagerTransactionRejected` | transactionId | `{transactionId, providerId, externalTransactionId, walletId, kind, money, failureCode}` |
| `WalletBalanceChanged` | walletId | README §11 `WalletBalanceChangedData` |
| `WagerTransactionPendingReference` | transactionId | `{transactionId, providerId, externalTransactionId, referenceExternalTransactionId, nextAttemptAt}` |

Consumidores downstream **devem** deduplicar por `eventId` (entrega at-least-once).
