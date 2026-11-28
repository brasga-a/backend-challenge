# Spec 03 — Use cases (o coração do desafio)

## ProcessWagerTransactionUseCase

Entrada única para HTTP **e** SQS.

```ts
execute(cmd: {
  request: WagerRequest;          // DTO já validado (Money parseado)
  idempotencyKey: string;
  correlationId: string;
  inbox?: { consumerName: string; messageId: string; payloadHash: string };
}): Promise<WagerResult>          // { transaction, balance, idempotentReplay }
```

### Algoritmo (uma transação SQL, READ COMMITTED)

```
payloadHash = sha256(canonicalJson(businessFields(request)))

em.transactional(async em => {
  SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '5s';

  1. if inbox:
       INSERT INTO inbox_messages ... ON CONFLICT DO NOTHING RETURNING 1
       se não inseriu → carrega tx por (providerId, idempotencyKey) → return replay

  2. wallet = SELECT ... FROM wallets WHERE id = $walletId FOR UPDATE
       ausente → throw WalletNotFound (422, não persiste)

  3. existing = tx por (providerId, idempotencyKey) OU (providerId, externalTransactionId)
       existe e hash igual  → return replay(existing)
       existe e hash difere → throw IdempotencyConflict (409)

  4. tx = WagerTransaction.create(...)            // PENDING, em memória
     reference = kind tem referência ? repo.findByExternal(providerId, refExtId) : undefined
     decision = WagerPolicy.decide(tx, wallet, reference, alreadyReversed)

  5. switch decision:
       APPLY:
         entry = direction == DEBIT ? wallet.debit(...) : wallet.credit(...)
         (debit rejeitado → tx.reject(INSUFFICIENT_FUNDS | REVERSAL_INSUFFICIENT_FUNDS))
         senão tx.markProcessed(refId, now, wallet.balance)
               persist wallet (UPDATE ... WHERE id AND version = expected)
               insert ledger entry
               outbox: WagerTransactionProcessed + WalletBalanceChanged
       NO_BALANCE_EFFECT: tx.markProcessed(...); outbox: WagerTransactionProcessed
       REJECT:  tx.reject(code, wallet.balance); outbox: WagerTransactionRejected
       WAIT_REFERENCE: tx.markPendingReference(now); outbox: WagerTransactionPendingReference

  6. insert tx
  7. if inbox: UPDATE inbox SET processed_at = now()
})  // COMMIT — só depois disso: resposta HTTP / ack SQS
```

Erros de saída do `transactional`:
- `23505` (unique) em `uq_tx_provider_key`/`uq_tx_provider_external` → **reexecutar uma vez** (vai cair no passo 3);
- `55P03` (lock_not_available), `57014` (statement timeout), conexão → `TransientError`;
- `23514`/`P0001` vindos dos triggers/checks → bug → `FAILED`/500 + log error (nunca deveria acontecer).

### Por que o lock vem antes da consulta de idempotência

50 cópias paralelas da mesma BET: todas param no `FOR UPDATE` da mesma wallet. A primeira processa e commita; cada uma das 49 seguintes entra, encontra a tx no passo 3 e devolve replay. Nenhum retry, nenhum débito duplicado.

## ResolvePendingReferenceUseCase (worker)

```
loop a cada 1s (todas as instâncias):
  ids = tx curta:
     SELECT id FROM wager_transactions
      WHERE status='PENDING_REFERENCE' AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED;
     UPDATE ... SET next_attempt_at = now() + interval '30 s'   -- lease
  para cada id (tx própria):
     wallet FOR UPDATE  (mesma ordem de lock do fluxo principal)
     tx = SELECT ... FOR UPDATE; se status ≠ PENDING_REFERENCE → skip
     reference = findByExternal(...)
     ainda ausente:
        exhausted? → tx.reject(REFERENCE_NOT_FOUND) + WagerTransactionRejected
        senão     → tx.scheduleReferenceRetry(now)
     presente → mesma decisão do passo 4–5 acima (reusar WagerPolicy + aplicação)
```

## CreateWalletUseCase

Uma transação: INSERT wallet (`23505` em `uq_wallet_player_currency` → 409 `WALLET_ALREADY_EXISTS`); se saldo inicial > 0: tx `OPENING` (`provider_id='internal'`, `external_transaction_id = 'opening:'+walletId`, `idempotency_key` idem), ledger CREDIT versão 1, outbox `WalletBalanceChanged`.

## ReconcileWalletUseCase

`REPEATABLE READ READ ONLY`: wallet + `SUM` por direção + verificação de cadeia (`LAG(balance_after) OVER (ORDER BY wallet_version)`), contagem de entradas. Divergência → log error + métrica + `consistent:false`. Não altera nada.

## Consultas

- `GET /wallets/:id/ledger?cursor&limit`: ordem `wallet_version DESC`; cursor = base64url(`{"v": <wallet_version>}`) — estável porque `wallet_version` é único e imutável por wallet. `limit` 1..200, default 50.
