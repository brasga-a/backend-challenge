# Invariantes

Cada invariante tem: **origem** (enunciado), **garantia** (onde é imposta — preferir schema), **prova** (teste). Uma invariante sem prova não está cumprida.

Camadas: `DB` = constraint/trigger/índice · `DOM` = classe de domínio · `UC` = use case · `INF` = infraestrutura.

## Financeiras

| ID | Invariante | Origem | Garantia | Prova |
|---|---|---|---|---|
| INV-F01 | Dinheiro nunca é `number`/float | §5.1 | DOM `Money` (bigint) · DB `numeric(20,2)` · lint: proibir `parseFloat`/`Number(` em `money` | unit Money; grep no CI |
| INV-F02 | Saldo nunca negativo | §3, §6.2 | DB `CHECK balance_amount >= 0` · DOM `Wallet.debit` | unit Wallet; concorrência C2; schema test |
| INV-F03 | Toda mudança de saldo tem exatamente um lançamento, e vice-versa | §6.2 | DOM `debit/credit` retornam o lançamento · UC persiste ambos na mesma tx · DB `uq_ledger_wallet_version` | invariante final em todos os testes |
| INV-F04 | `balance_after = balance_before ± amount` | §6.4 | DB `ck_ledger_arithmetic` · DOM `WalletLedgerEntry.create` | unit + schema test |
| INV-F05 | Ledger é append-only | §5.5 | DB triggers `UPDATE/DELETE/TRUNCATE` | schema test |
| INV-F06 | ≤ 1 lançamento por (wallet, transação) | §6.4 | DB `uq_ledger_wallet_tx` | schema test |
| INV-F07 | LOSS e REJECTED não geram lançamento | §6.4, §7.6 | DOM `WagerPolicy` · UC | unit regras; integração |
| INV-F08 | Operação na moeda da wallet | §6.2 | DOM `assertSameCurrency` → `CURRENCY_MISMATCH` | unit conflito de moeda |
| INV-F09 | Uma reversão por referência; valor igual à referência | §7.4, §7.5, ADR-007 | DOM `WagerPolicy` · DB `uq_tx_single_reversal` + `ck_tx_reversal_resolved` (0002) | unit; concorrência REFUND ∥ ROLLBACK da mesma BET (HTTP + consumer) e um deles via `PendingReferenceWorker`: 1 reversão `PROCESSED`, 1 crédito |
| INV-F10 | Referência do mesmo provider/player/wallet/moeda/rodada | §7, regra 2 | DOM `WagerPolicy` → `REFERENCE_MISMATCH` | unit |
| INV-F11 | Reversão que negativaria → `REVERSAL_INSUFFICIENT_FUNDS` ≠ `INSUFFICIENT_FUNDS` | §7.9 | DOM | unit |
| INV-F12 | `wallet.balance == Σ ledger` | §13 | UC reconciliação | final de todo teste |
| INV-F13 | Uma wallet por `playerId + currency` | §6.2 | DB `uq_wallet_player_currency` | integração (409) |
| INV-F14 | `version` inicia em 1 e só incrementa quando o saldo muda | §6.2 | DOM `Wallet` | unit |

## Concorrência

| ID | Invariante | Origem | Garantia | Prova |
|---|---|---|---|---|
| INV-C01 | Sem lost update | §6.2, §5.7 | INF `FOR UPDATE` (ADR-001) · DB `uq_ledger_wallet_version` · `UPDATE … WHERE version = $expected` | C2, C4 |
| INV-C02 | Sem lock global | §5.6 | lock por linha de wallet | C3: com a wallet A travada em outra conexão, operações na wallet B concluem antes de liberar A |
| INV-C03 | Correto com ≥ 3 instâncias | §5.8, §8 | nenhum estado de correção em memória | C4 (3 processos) |
| INV-C04 | Sem I/O externo dentro da transação financeira | ADR-001 | revisão de código | revisão |

## Idempotência

| ID | Invariante | Origem | Garantia | Prova |
|---|---|---|---|---|
| INV-I01 | Mesma operação nunca aplica duas vezes | §3 | DB `uq_tx_provider_key`, `uq_tx_provider_external` · UC sob lock | C1 (50×) |
| INV-I02 | Mesma key + payload diferente → conflito, nunca replay | §6.3, §9 | UC compara `payload_hash` (tx) e hash de envelope (inbox) · regra de 5 casos da ADR-004 | unit dos 5 casos + integração 409 + inbox com payload/key divergente → DLQ |
| INV-I03 | Replay devolve o resultado original (incl. saldo da época, na moeda da wallet) | §7.7 | DB `result_balance_amount` + `result_balance_currency` (0002) | integração (inclui `CURRENCY_MISMATCH` USD em wallet BRL) |
| INV-I04 | Idempotência nunca em memória | §5.2 | só DB | revisão |
| INV-I05 | Mensagem da fila processada no máximo uma vez | §10 | DB PK inbox, mesma tx | integração redelivery; C5 |

## Estados

| ID | Invariante | Origem | Garantia | Prova |
|---|---|---|---|---|
| INV-S01 | Terminal não muda | §6.3 | DOM `InvalidTransactionStateError` · DB trigger `forbid_terminal_change` | unit + schema test |
| INV-S02 | `REJECTED`/`FAILED` ⇔ `failure_code` presente | §7.2 | DB `ck_tx_failure_code` | schema test |
| INV-S03 | REFUND/ROLLBACK exigem referência | §7.1 | DOM `create` · DB `ck_tx_reference_required` | unit + schema |
| INV-S04 | OPENING é interno | §6.3 | API/consumer rejeitam · DB `ck_tx_opening_internal` | integração 400 |
| INV-S05 | PENDING_REFERENCE eventualmente termina (TTL) | §7.1 | worker + `referenceRetryExhausted` | integração com TTL curto |

## Mensageria

| ID | Invariante | Origem | Garantia | Prova |
|---|---|---|---|---|
| INV-M01 | Evento nunca publicado antes do commit | §5.4 | só o `OutboxPublisher` publica, lendo linhas commitadas | revisão + C5 |
| INV-M02 | Evento confirmado nunca se perde | §3, §11 | outbox persistida na mesma tx | C5/C8 (crash + restart) |
| INV-M03 | Inbox, tx, wallet, ledger e outbox atômicos | §6.5, §11 | uma `em.transactional()` | integração com falha injetada antes do commit (nada persiste) |
| INV-M04 | `ack` só após commit | §10 | consumer | C5 |
| INV-M05 | Payload de evento só com `MoneyProps` | §11 | tipos | unit `toJSON` |
| INV-M06 | `WalletBalanceChanged` só quando saldo muda | §11 | UC | integração LOSS/REJECTED |
