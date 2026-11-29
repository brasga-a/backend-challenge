# Design 01 — Use cases (o coração do desafio)

> Fontes: ADR-001 (lock), ADR-002 (MikroORM), ADR-004 (idempotência), ADR-007 (reversão), ADR-010 (erros). Em conflito, a ADR vence.

## ProcessWagerTransactionUseCase

Entrada única para HTTP **e** SQS.

```ts
execute(cmd: {
  request: WagerRequest;          // DTO já validado (Money parseado)
  idempotencyKey: string;
  correlationId: string;
  inbox?: { consumerName: string; messageId: string };
}): Promise<WagerResult>          // { transaction, balance, idempotentReplay }
```

### Algoritmo (uma transação SQL, READ COMMITTED, num `em.fork()` novo)

```
payloadHash  = sha256(canonicalJson(businessFields(request)))
envelopeHash = sha256(canonicalJson({ idempotencyKey, ...businessFields(request) }))   // só inbox

walletGate.run(walletId, …)                // G8: 1 por wallet por instância pega conexão; os outros esperam ≤ 2 s → LOCK_TIMEOUT
em.transactional(async em => {             // `em` do callback; nunca o EM injetado (ADR-002)
  SET LOCAL lock_timeout = '2s'; SET LOCAL statement_timeout = '5s';
  SET LOCAL idle_in_transaction_session_timeout = '3s';              // G8, ADR-001 R1

  1. wallet = SELECT ... FROM wallets WHERE id = $walletId FOR UPDATE     // primeira leitura do fork
       ausente → throw WalletNotFound (422; nada persiste, key não é reservada)
     dono (G8, ADR-006): sem dono → owner_provider_id = providerId (UPDATE … WHERE owner_provider_id IS NULL)
                         dono ≠ providerId → throw WalletNotFound (mesma resposta de inexistente)

  2. if inbox:                                                           // sob o lock (ADR-001)
       INSERT INTO inbox_messages (..., payload_hash = envelopeHash) ON CONFLICT DO NOTHING RETURNING 1
       não inseriu → SELECT payload_hash FROM inbox_messages WHERE (consumer_name, message_id)
         diferente           → throw IdempotencyConflict (consumer: PERMANENT, DLQ)
         igual, tx existe    → return replay(tx por providerId+idempotencyKey)
         igual, tx ausente   → throw InvariantViolation (ADR-010)

  3. byKey = tx por (providerId, idempotencyKey); byExt = tx por (providerId, externalTransactionId)
       tabela da ADR-004 Decision 5:
         nenhuma                       → segue
         byKey == byExt, hash igual    → replay(byKey)
         byKey só, hash igual          → replay(byKey)
         qualquer outro caso           → throw IdempotencyConflict (409)
       replay: inbox (se inserida no passo 2) recebe processed_at antes de retornar

  4. tx        = WagerTransaction.create(...)                          // PENDING, em memória
     reference = kind tem referência ? repo.findByExternal(providerId, refExtId) : undefined
     reference terminal → pendentes mais antigas da mesma referência (FOR UPDATE) são resolvidas antes,
                          com o mesmo código do worker (G8, ADR-009)
     alreadyReversed = reference e (reversão ou WIN/LOSS) ? repo.hasProcessedReversal(reference.id) : false
     alreadySettled  = reference e WIN/LOSS ? repo.hasProcessedSettlement(reference.id)          // ADR-014
                     : reference BET e REFUND/ROLLBACK ? repo.hasActiveSettlement(reference.id)      // ADR-007 R1
                     : false
     outcome   = settleWager({ tx, wallet, reference, referenceAlreadyReversed, referenceAlreadySettled, now, ids, retryPolicy, correlationId, causationId })
       // cálculo puro do domínio: decide, aplica debit/credit na wallet em memória,
       // marca a tx (PROCESSED/REJECTED/PENDING_REFERENCE) e devolve ledgerEntry? + events[]

  5. escrita, nesta ordem (FK ledger → tx é imediata):
       a. INSERT wager_transactions (inclui result_balance_amount + result_balance_currency)
       b. se outcome.ledgerEntry:
            INSERT wallet_ledger_entries
            UPDATE wallets SET balance_amount, version, updated_at
              WHERE id = $id AND version = $expected   → affectedRows ≠ 1 → InvariantViolation
       c. INSERT outbox_messages (outcome.events):
            APPLY             → WagerTransactionProcessed + WalletBalanceChanged
            NO_BALANCE_EFFECT → WagerTransactionProcessed            (LOSS)
            REJECT            → WagerTransactionRejected
            WAIT_REFERENCE    → WagerTransactionPendingReference
       d. if inbox: UPDATE inbox_messages SET processed_at = now()
})  // COMMIT — só depois disso: resposta HTTP / ack SQS
```

Ledger, inbox e outbox via `em.insert` (sem ficar gerenciados); um único flush no fim do callback (ADR-002 R5).

### Erros de saída do `transactional` (tradutor na infraestrutura, por `code` + `err.constraint`)

| Erro | Tratamento |
|---|---|
| `23505` em `uq_tx_provider_key` / `uq_tx_provider_external` | reexecuta **uma vez**, fora da transação, em `em.fork()` novo → cai no passo 3 (replay ou 409) |
| `23505` em `uq_tx_single_reversal` | reexecuta **uma vez** em fork novo → sob o lock `alreadyReversed = true` → `REJECTED / ALREADY_REVERSED`; log `warn` + `reversal_unique_violation_total` (ADR-007) |
| `23505` em `uq_tx_single_settlement` (G8) | reexecuta **uma vez** → `REJECTED / REFERENCE_ALREADY_SETTLED`; log `warn` + `settlement_unique_violation_total` (ADR-014) |
| `55P03` (lock), classes `08`/`25`/`40`/`53`/`57`/`58`, errno de socket (`ECONNRESET`…), código desconhecido, pool, `Query read timeout` | `TransientError` → 503 / retry SQS (ADR-010 §3, G8) |
| classes `22`/`23`/`42`/`P0`/`XX` (ex. `23514`, `P0001`, outro `23505`), `InvariantViolation` | `INTERNAL_INVARIANT_VIOLATION`: grava a tx como `FAILED` numa **transação nova** e responde 500 (ADR-010) |

### Por que o lock vem antes de inbox e idempotência

50 cópias paralelas da mesma BET: todas param no `FOR UPDATE` da mesma wallet. A primeira processa e commita; cada uma das 49 seguintes entra, encontra a tx no passo 3 (ou a inbox no passo 2) e devolve replay. Nenhum retry, nenhum débito duplicado. Sem fast path sem lock por ora (ADR-001).

## ResolvePendingReferenceUseCase (worker)

```
loop a cada 1s (todas as instâncias):
  claim (tx curta, sem lock de wallet):
     SELECT id, next_attempt_at FROM wager_transactions
      WHERE status='PENDING_REFERENCE' AND next_attempt_at <= now()
      ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED;
     UPDATE ... SET next_attempt_at = now() + interval '30 s'   -- lease; guarda o valor gravado
  para cada id (tx própria, fork novo):
     wallet FOR UPDATE                                             (mesma ordem do fluxo principal)
     tx = SELECT ... FOR UPDATE
       status ≠ PENDING_REFERENCE ou next_attempt_at ≠ lease gravado → skip (claim vencido/substituído)
     reference = findByExternal(...); alreadyReversed = ...
     outcome = settleWager(...)        // mesmo cálculo do passo 4; o domínio decide:
        WAIT_REFERENCE e esgotado (12 tentativas ou 1 h) → REJECTED / REFERENCE_NOT_FOUND + WagerTransactionRejected
        WAIT_REFERENCE e não esgotado                    → scheduleReferenceRetry (sem evento novo)
        APPLY / NO_BALANCE_EFFECT / REJECT               → igual ao passo 5
     escrita: UPDATE da tx (não INSERT) + passo 5b/5c
```

Detalhes de backoff, TTL, lease e ordem entre pendentes: [ADR-009](../adrs/ADR-009-pending-reference-retry.md).

## CreateWalletUseCase

Uma transação: INSERT wallet (`23505` em `uq_wallet_player_currency` → 409 `WALLET_ALREADY_EXISTS`).

- Saldo inicial **> 0**: tx `OPENING` `PROCESSED` (`provider_id='internal'`, `external_transaction_id = idempotency_key = 'opening:'+walletId`), ledger CREDIT com `wallet_version = 1`, outbox `WagerTransactionProcessed` **e** `WalletBalanceChanged` (README §11: "qualquer transação aplicada").
- Saldo inicial **= 0**: nenhuma tx, nenhum lançamento, nenhum evento; wallet em `version = 1`. O primeiro lançamento futuro terá `wallet_version = 2`.

## ReconcileWalletUseCase

`REPEATABLE READ READ ONLY`: wallet + soma líquida do ledger com `round(net, 2)` (escala fixa, inclusive wallet vazia — ADR-003 R3) e flag `in_range` (`abs(net) < 1e18`) em vez de cast para `numeric(20,2)`, para um agregado fora da faixa não estourar com `22003` (plano do G6, D14; conformidade D-07), verificação de cadeia (`LAG(balance_after) OVER (ORDER BY wallet_version)`), contagem de entradas. Valores chegam como string → `Money.fromStored`; um agregado fora da faixa de `numeric(20,2)` é reportado como divergência, não como erro de formato. Divergência → log error + métrica + `consistent:false`. Não altera nada.

## Consultas

- `GET /wallets/:id/ledger?cursor&limit`: ordem `wallet_version DESC`; cursor = base64url(`{"v": <wallet_version>}`) — estável porque `wallet_version` é único e imutável por wallet. `limit` 1..200, default 50.
