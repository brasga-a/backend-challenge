# Spec 04 — Contratos de mensageria

## Filas (criadas pelo init do LocalStack)

| Fila | Tipo | Uso |
|---|---|---|
| `wager-transactions.fifo` | FIFO, `ContentBasedDeduplication=false`, redrive → DLQ `maxReceiveCount=5`, `VisibilityTimeout=30` | entrada |
| `wager-transactions-dlq.fifo` | FIFO | mensagens permanentes / esgotadas |
| `wagering-events.fifo` | FIFO | saída da outbox (eventos de integração) |

## Mensagem de entrada

README §10. `MessageGroupId = data.walletId`, `MessageDeduplicationId = messageId`.

`messageId` (G8, revisão A M3/B2): 1 a 128 caracteres ASCII visíveis (`^[!-~]{1,128}$`), a mesma regra do `MessageDeduplicationId`; fora disso → DLQ `VALIDATION_ERROR`. A inbox deduplica por `(consumerName, messageId)` com `consumerName = wager-transactions-consumer:<providerId>`, então dois providers podem usar o mesmo `messageId`. O FIFO, porém, deduplica por fila durante 5 min: produtores devem usar `messageId` único entre providers (UUID) ou `MessageDeduplicationId = "<providerId>:<messageId>"`, senão o SQS descarta a segunda mensagem em silêncio.
O `messageId` do **corpo** é a chave da inbox (não o `MessageId` do SQS — ele muda por envio). Destino de cada caso (ack, retry, DLQ): ADR-011.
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

Fonte: classes em `src/modules/messaging/domain/events/wagering-events.ts` (G2). Este contrato descreve a forma **serializada**; mudança de campo → nova `version`. Todos os campos abaixo são **obrigatórios**; `null` só onde indicado; nada é omitido. Dinheiro sempre `MoneyProps`.

| eventType | aggregateId | data |
|---|---|---|
| `WagerTransactionProcessed` | transactionId | `{transactionId, providerId, externalTransactionId, walletId, playerId, roundId, gameId, kind, money, referenceTransactionId: string \| null, balanceAfter}` |
| `WagerTransactionRejected` | transactionId | `{transactionId, providerId, externalTransactionId, walletId, kind, money, failureCode}` |
| `WalletBalanceChanged` | walletId | `{walletId, transactionId, direction, money, balanceBefore, balanceAfter, walletVersion}` (README §11) |
| `WagerTransactionPendingReference` | transactionId | `{transactionId, providerId, externalTransactionId, walletId, kind, referenceExternalTransactionId, nextAttemptAt: ISO-8601}` |

Emitidos por: APPLY → Processed + BalanceChanged; LOSS → Processed; REJECT → Rejected; pendência → PendingReference; abertura com saldo > 0 → Processed (`kind: "OPENING"`, `providerId: "internal"`) + BalanceChanged.

Exemplo (`data` de `WagerTransactionProcessed` de uma BET sem referência):

```json
{
  "transactionId": "0192f298-345e-7e38-af88-e43f851a819d",
  "providerId": "provider-a", "externalTransactionId": "transaction-123",
  "walletId": "0192f291-27dd-7d3f-8071-5f8685deef37",
  "playerId": "0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1",
  "roundId": "round-987", "gameId": "fortune-chimp", "kind": "BET",
  "money": { "amount": "25.00", "currency": "BRL" },
  "referenceTransactionId": null,
  "balanceAfter": { "amount": "975.00", "currency": "BRL" }
}
```

Exemplo (`data` de `WagerTransactionPendingReference`):

```json
{
  "transactionId": "0192f2a0-1111-7000-8000-000000000001",
  "providerId": "provider-a", "externalTransactionId": "refund-77",
  "walletId": "0192f291-27dd-7d3f-8071-5f8685deef37", "kind": "REFUND",
  "referenceExternalTransactionId": "transaction-123",
  "nextAttemptAt": "2026-07-29T15:00:01.000Z"
}
```

Fixtures de serialização dos testes unitários conferem os quatro contratos.

Consumidores downstream **devem** deduplicar por `eventId` (entrega at-least-once; a deduplicação do FIFO só cobre 5 min) e usar `walletVersion` para ordenar mudanças de saldo (ordem entre publishers é aproximada — ADR-005).
