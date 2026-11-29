# ADR-011: Consumer SQS — classificação de erros, retry, DLQ e shutdown

## Status
Accepted

## Context
FACT README §10: o consumer reutiliza o mesmo use case do HTTP, deduplica por inbox `(consumerName, messageId)`, faz ack **somente após o commit**, distingue erros de **negócio** (terminal, ack), **transitórios** (retry com backoff) e **permanentes** (DLQ), respeita um limite de tentativas antes da DLQ, em `SIGTERM` conclui o que está em andamento ou devolve a visibilidade, e suporta redelivery sem duplicar efeitos. §5.3: FIFO não é garantia. §2: a fila é canal interno confiável.

## Decision

### Recebimento
Long polling (`WaitTimeSeconds=20`, até 10 mensagens), `VisibilityTimeout = 30 s`. Mensagens do mesmo `MessageGroupId` (= `walletId`) em sequência; grupos diferentes em paralelo (até 8). A ordenação FIFO é otimização; o banco garante as invariantes (ADR-001, ADR-004).

### Tabela de destino

| Caso | Estado persistido | Inbox | Ação no SQS |
|---|---|---|---|
| Processada, rejeitada (negócio) ou pendente de referência | tx (`PROCESSED`/`REJECTED`/`PENDING_REFERENCE`) | inserida + `processed_at` | `DeleteMessage` após o commit |
| Replay (inbox já existe com mesmo hash, ou tx encontrada por key) | nada novo | `processed_at` na linha inserida | `DeleteMessage` |
| `WALLET_NOT_FOUND` | nada (rollback) | nada | `DeleteMessage` + log `warn` + `wallet_not_found_total{source="sqs"}` (negócio, ADR-004) |
| JSON/schema inválido, `INVALID_MONEY`, `kind = OPENING` | nada | nada | **permanente** → DLQ |
| `IdempotencyConflict` (inbox com hash diferente, ou 409 da ADR-004) | nada (rollback) | nada | **permanente** → DLQ |
| `FAILED` (`INTERNAL_INVARIANT_VIOLATION`) | tx `FAILED` em transação nova (ADR-010) | nada | **permanente** → DLQ; reentregas viram replay de `FAILED` |
| Transitório (DB, lock/statement timeout, pool, SQS) | nada (rollback) | nada | sem ack; `ChangeMessageVisibility(min(2^ApproximateReceiveCount, 60) s)` + `sqs_retries_total` |

**Limite:** redrive policy `maxReceiveCount = 5` → `wager-transactions-dlq.fifo` como rede de segurança para transitórios que nunca se resolvem.

### Banco fora, ordem do grupo e visibilidade (G8)
- **Pausa com o banco fora** (revisão B G3, revisão A M4): depois de um retry `TRANSIENT_UNAVAILABLE`, o consumer só volta a chamar `ReceiveMessage` quando um `select 1` (prazo 1 s) passa; entre probes espera 1, 2, 4, 8 e depois 10 s. Assim uma queda do PostgreSQL gasta no máximo uma tentativa por mensagem em voo, em vez de esgotar as 5 em ~62 s. `LOCK_TIMEOUT` não pausa (o banco está de pé).
- **Ordem do grupo** (revisão A M1): quando uma mensagem do grupo recebe `RETRY`, as seguintes do mesmo grupo no lote não são processadas; voltam com o mesmo atraso (`ChangeMessageVisibility`), e o FIFO as entrega de novo na ordem original.
- **Heartbeat de visibilidade** (revisão A M5, revisão B M3; R1): a cada 1/3 do `VisibilityTimeout` da fila (lido com `GetQueueAttributes` no boot), as mensagens do lote que ainda não têm destino ganham de novo o tempo inteiro (`ChangeMessageVisibilityBatch`). Não gasta `ApproximateReceiveCount`. A mensagem com destino decidido sai do heartbeat antes de o destino ser aplicado, para o heartbeat não sobrescrever o atraso de um retry.

### Envio explícito à DLQ (permanentes)
`SendMessage` na DLQ com o corpo original, `MessageGroupId` = o da mensagem original, `MessageDeduplicationId` = `messageId` do corpo (ou o `MessageId` do SQS se o corpo for ilegível) e atributos `errorCode`, `originalMessageId`, `receiveCount`. **`DeleteMessage` só depois do `SendMessage` confirmado.** Se o envio falhar, não deleta: a mensagem volta pela visibilidade e, no limite, o redrive a leva à DLQ. Métrica `sqs_dlq_messages_total{reason}`.

### Shutdown (`SIGTERM`/`SIGINT`)
1. Para o polling (`AbortController` no long poll em curso).
2. Aguarda as mensagens em processamento até `SHUTDOWN_GRACE_MS = 20 000`.
3. As que não terminaram recebem `ChangeMessageVisibility(0)` e voltam imediatamente.
4. Para `OutboxPublisher` e `PendingReferenceWorker` (terminam o lote atual), fecha HTTP e ORM. NestJS: `enableShutdownHooks()` + `OnApplicationShutdown`.

### Confiança da fila (D10)
A fila é canal interno confiável (README §2): não há autenticação por mensagem. O `providerId` do corpo passa pelas mesmas validações de domínio e é logado em toda mensagem. Restringir `SendMessage` por IAM ou exigir JWS em atributo fica como limitação documentada.

## Alternatives considered
- **Deixar todo permanente para o redrive** — mais simples, mas gasta 5 recebimentos com backoff numa mensagem que nunca vai passar e perde o `errorCode`.
- **Ack em `IdempotencyConflict`** — esconderia um bug do produtor sem rastro.
- **DLQ para `WALLET_NOT_FOUND`** — preserva o payload, mas o README classifica erro de negócio como terminal com ack; fica com log + métrica.

## Consequences
Cada mensagem termina em exatamente um destino auditável. Duplicatas de envio à DLQ são possíveis (crash entre `SendMessage` e `DeleteMessage`) e deduplicadas pelo FIFO dentro de 5 min.

## Risk
**R1. Processamento acima do `VisibilityTimeout`.** *Nível: moderado.* *(Heartbeat adotado no G8.)* Com lock timeout de 2 s e statement timeout de 5 s uma mensagem não deveria passar de ~10 s, mas pausas longas a fariam reaparecer em outra instância. *Suggest*: manter a inbox sob o lock como garantia (a segunda vira replay) e medir `wager_processing_duration_seconds{source="sqs"}`.

## Revisit conditions
Mais de um consumer de negócio na mesma fila, ou tempo de processamento p99 acima de 10 s.

## Evidence
Integração: redelivery idêntico → replay; mesmo `messageId` com payload/key diferente → DLQ, saldo intacto; JSON inválido → DLQ com `errorCode`; falha no `SendMessage` da DLQ → mensagem não é deletada; transitório → retry e DLQ após 5 recebimentos. Concorrência C5 (crash após commit e antes do ack) e shutdown com mensagem em voo.

## Confidence
Alta.
