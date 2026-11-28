# Revisão independente A — caça a falhas (código + testes adversariais)

- **Data:** 2026-11-28 (≈ 17:00–17:40 BRT) · **Revisor:** Claude (revisão A; a revisão B roda em paralelo, sem coordenação)
- **Base revisada:** `main` em `c620567` (G0–G7). Branch desta revisão: `review-a-falhas`.
- **Escopo:** dinheiro/precisão, concorrência e locks, idempotência/inbox, outbox, auth e isolamento entre providers, erros e DLQ, shutdown.
- **Regra seguida:** nenhum arquivo de `src/**`, migration ou teste existente foi alterado. Os testes novos ficam em `test/review-a/` (pasta nova) e **documentam o comportamento observado**: um teste verde ali pode estar confirmando uma falha (o comentário diz o esperado).

## Resumo

Nenhuma falha **grave** encontrada: em nenhum ataque o saldo ficou negativo, o ledger divergiu, um débito duplicou ou uma referência foi revertida duas vezes. As garantias de banco (lock por wallet, constraints, triggers, inbox na mesma transação) seguraram tudo o que tentei, inclusive uma tempestade mista em 2 instâncias.

Os achados são de **ordem, regras de negócio na borda e operação**:

| # | Nível | Achado | Reproduzido? |
|---|---|---|---|
| M1 | Moderado (alto) | Consumer quebra a ordem FIFO do grupo depois de um transitório: a 2ª mensagem do lote passa na frente da 1ª | Sim, 3/3 |
| M2 | Moderado | ADR-009 ("a primeira reversão recebida vence") só vale entre pendentes; uma reversão nova pelo fluxo principal fura a fila | Sim |
| M3 | Moderado | Inbox e dedup do FIFO por `messageId` sem `providerId`: dois providers com o mesmo `messageId` colidem | Sim (DLQ) |
| M4 | Moderado | Orçamento de retry ≈ 60 s antes do redrive: queda de banco > ~1 min manda mensagens válidas para a DLQ sem `errorCode` | Análise |
| M5 | Moderado | `VisibilityTimeout` de 30 s conta desde o `ReceiveMessage` do lote; o processamento em série do grupo acumula tempo (ADR-011 R1 subestima) | Análise |
| M6 | Moderado (decisão) | Wallet sem dono por provider: `provider-b` debita qualquer wallet cujo `walletId`+`playerId` conheça | Sim |
| B1 | Baixo | Crédito que estoura `numeric(20,2)` vira `FAILED`/500 permanente em vez de rejeição de negócio | Sim |
| B2 | Baixo | `MessageDeduplicationId` da DLQ usa o `messageId` do corpo sem restringir caracteres (AWS real recusa espaço) | Parcial (LocalStack aceita) |
| B3 | Baixo | Suíte `bun run test` não é hermética: 3 falhas na rodada completa que passam isoladas | Sim |
| B4 | Baixo | `/metrics` público na mesma porta da API | Leitura |
| B5 | Baixo (doc) | `MEMORY.md` → "Estado atual" ainda diz que G6/G7 aguardam merge | Leitura |

Já conhecidos e documentados (não contam como achado novo): ordem da outbox entre publishers (ADR-005 R2), sem limite de tentativas da outbox (ADR-005 R5), teto de ≈ 40 eventos/s por instância (ADR-012 *Proposed*), hot wallet (ADR-013 *Proposed*).

## Evidência executada

```
docker compose -p reva-test -f docker-compose.test.yml up -d --wait     # projeto compose próprio
bun run migration:up                                                     # 0001 + 0002
env COMPOSE_PROJECT_NAME=reva-test bun run test:schema                   # SCHEMA CHECK: ALL PASSED
env -u BUN_OPTIONS bun run test                                          # 579 pass / 3 fail (ver B3)
env -u BUN_OPTIONS COMPOSE_PROJECT_NAME=reva-test bun test --preload ./test/support/setup.ts --timeout 60000 \
  test/integration/fault-injection.test.ts test/concurrency/c6-two-publishers.test.ts \
  test/integration/health-timeout.test.ts                                # 3 pass / 0 fail
bun run typecheck · bun run typecheck:tests · bun run check:domain-purity  # OK
env -u BUN_OPTIONS bun test --preload ./test/support/setup.ts --timeout 120000 test/review-a   # 12 pass
```

Testes novos (`test/review-a/`):

| Arquivo | O que tenta | Resultado |
|---|---|---|
| `adversarial-http.test.ts` | JSON malformado, corpo de 200 KB, key só com espaços, estouro de saldo, ordem de reversões, provider cruzado | resistiu nos 3 primeiros; confirma B1, M2, M6 |
| `adversarial-sqs.test.ts` | ordem FIFO após transitório, `messageId` repetido entre providers, `providerId: "internal"` pela fila, `messageId` com espaço | confirma M1, M3; `internal` → DLQ `VALIDATION_ERROR` (resistiu) |
| `adversarial-shutdown.test.ts` | `SIGTERM` com POST esperando o lock da wallet | resistiu: 201 e saldo 75.00 |
| `adversarial-concurrency.test.ts` | 2 instâncias, 3 wallets × 40 BETs + WIN/LOSS + REFUND ∥ ROLLBACK ∥ ROLLBACK-do-REFUND + replays concorrentes | resistiu: 0 reversão dupla, ledger consistente |

Saída de uma rodada da tempestade (os números variam com a corrida; o invariante não): BET 120 PROCESSED; REFUND 63 PROCESSED / 57 ALREADY_REVERSED; ROLLBACK 108 PROCESSED / 63 ALREADY_REVERSED / 46 REFERENCE_NOT_PROCESSED / 23 PENDING_REFERENCE; WIN 60; LOSS 60. `assertLedgerConsistent` verde nas 3 wallets.

---

## M1 — Ordem FIFO do grupo quebra depois de um transitório (Moderado, alto)

**Onde:** `src/modules/messaging/infrastructure/sqs-wager.consumer.ts:122-129` (laço do grupo) e `:210-219` (`RETRY`).

**O que acontece:** o consumer recebe um lote, agrupa por `MessageGroupId` e processa o grupo em série. Quando a 1ª mensagem do grupo dá transitório (`LOCK_TIMEOUT`, banco), ele faz `ChangeMessageVisibility` nela e **continua** para a 2ª mensagem do mesmo grupo, que já está na memória. A 1ª volta depois, fora de ordem. A ADR-011 diz "mensagens do mesmo `MessageGroupId` (= `walletId`) em sequência".

**Reprodução** (`test/review-a/adversarial-sqs.test.ts`, teste "ordem FIFO"): wallet com 100.00; BET1 = 80.00 e BET2 = 80.00 enviadas num `SendMessageBatch` (mesmo grupo); o teste segura o `FOR UPDATE` da wallet por 3,5 s.

```
[review-a] FIFO: retries no grupo = 1
[review-a] FIFO: BET1 (1ª enviada) = REJECTED INSUFFICIENT_FUNDS | BET2 (2ª) = PROCESSED null
```

Pela ordem da fila, BET1 deveria ganhar o saldo. O ledger continua correto (o banco garante as invariantes, como manda o README §8), mas **o resultado de negócio muda** (qual aposta é aceita), e um par BET → REFUND do mesmo grupo vira REFUND pendente + worker, em vez de ser resolvido na hora.

**Sugestão (não implementada):** ao primeiro `RETRY` (ou erro não terminal) de um grupo, não processar as mensagens seguintes desse grupo no lote; devolver a visibilidade delas (`ChangeMessageVisibility` com o mesmo atraso, ou 0 e deixar o FIFO bloquear o grupo). Isso mantém "em sequência" e não muda a garantia do banco. Precisa de decisão do arquiteto (ADR-011 *Decision* não fala do caso).

## M2 — "Primeira reversão recebida vence" (ADR-009) furada pelo fluxo principal (Moderado)

**Onde:** `src/modules/wagering/application/process-wager-transaction.use-case.ts:179-196` (fluxo principal não olha pendentes irmãs) vs. `resolve-pending-reference.use-case.ts:85-89` (só o worker resolve as irmãs mais antigas antes).

**O que acontece:** a ADR-009 (Decision) diz que, ao resolver, as pendentes mais antigas da mesma referência são processadas antes, "para a primeira reversão recebida vencer". Mas isso só vale **dentro do worker**. Se chega um REFUND (BET ausente → `PENDING_REFERENCE`), depois a BET e logo depois um ROLLBACK da mesma BET, o ROLLBACK é aplicado na hora pelo fluxo principal, e o REFUND recebido antes termina `ALREADY_REVERSED`.

**Reprodução** (`adversarial-http.test.ts`, teste "ADR-009"):

```
[review-a] ROLLBACK recebido depois do REFUND pendente → 201 PROCESSED
[review-a] REFUND (primeiro recebido) terminou como REJECTED ALREADY_REVERSED
```

Saldo e ledger corretos (uma reversão só, ADR-007). O que quebra é a regra de ordem declarada. Neste exemplo o efeito no saldo é o mesmo (REFUND e ROLLBACK de BET creditam igual), mas o `failureCode` devolvido ao provider e os eventos publicados são os da operação "errada".

**Sugestão:** no fluxo principal, quando a tx nova é reversão e a referência já é terminal, sob o mesmo lock da wallet, chamar o mesmo `lockOlderPendingSiblings` + `settle` das irmãs antes de decidir a nova (código já existe no worker). Alternativa: documentar na ADR-009 que a regra vale só entre pendentes.

## M3 — `messageId` sem namespace de provider (Moderado)

**Onde:** `migrations/sql/0001_initial.up.sql:120-127` (PK `consumer_name, message_id`), `sqs-wager.consumer.ts:159` (`consumerName` fixo), `docs/spec/04-messaging.md:13` (`MessageDeduplicationId = messageId`).

**O que acontece:** o README §10 manda deduplicar por `(consumerName, messageId)`, e o código segue à risca. Mas o `messageId` é escolhido pelo produtor (o exemplo do README é `"msg-123"`). Se dois providers usam contadores próprios, a mensagem legítima do 2º:
1. dentro de 5 min, é **descartada em silêncio pelo próprio SQS FIFO** (mesmo `MessageDeduplicationId` na mesma fila): nunca chega ao consumer, não vai para a DLQ, não há log;
2. depois de 5 min, chega e vai para a DLQ como `IDEMPOTENCY_CONFLICT` (hash de envelope diferente).

**Reprodução** (`adversarial-sqs.test.ts`, teste "messageId reaproveitado por OUTRO provider", com `dedupId` diferente para simular o caso 2):

```
[review-a] provider-b com messageId repetido → IDEMPOTENCY_CONFLICT
```

Tx do provider-b não existe e a wallet dele fica em 100.00.

**Sugestão:** exigir `messageId` globalmente único (ex.: UUID, validado no schema da mensagem) **ou** usar `consumerName` por provider / `messageId` prefixado com `providerId` na inbox e no dedup. Como o README fixa a chave, a saída mais barata é documentar e validar o formato do `messageId` (decisão do arquiteto).

## M4 — Orçamento de retry curto antes do redrive (Moderado)

**Onde:** `src/modules/messaging/application/consumer-outcome.ts:286-289` (`min(2^receiveCount, 60)`), `infra/localstack/init-sqs.sh` (`maxReceiveCount = 5`).

**Conta:** atrasos 2 + 4 + 8 + 16 + 32 s ≈ **62 s** (mais ~2 s de lock timeout por tentativa) entre o 1º recebimento e a ida para a DLQ pelo redrive. Uma queda do PostgreSQL ou do pool de ~1 min (failover, restart) manda **todas as mensagens válidas em voo** para a DLQ, e pelo redrive, ou seja, **sem `errorCode`** (D9 do G6). Elas precisam de redrive manual e, por causa da inbox, é seguro reprocessar, mas nada avisa além da métrica de DLQ.

**Sugestão:** subir `maxReceiveCount` (ex.: 10, ≈ 6 min com teto de 60 s) ou usar o teto de 60 s mais cedo; e alarme em `sqs_dlq_messages_total` + profundidade da DLQ. Mudança de ADR-011 (parâmetro), não de código de domínio.

## M5 — Visibilidade de 30 s por lote, processamento em série por grupo (Moderado)

**Onde:** `sqs-wager.consumer.ts:85-131`.

**O que acontece:** o relógio de visibilidade das 10 mensagens começa no `ReceiveMessage`. Num lote com várias mensagens do mesmo grupo (hot wallet), elas são processadas uma a uma; com até 8 grupos em paralelo e 10 mensagens, um grupo pode esperar outro. Cada mensagem sob contenção pode levar até ~2 s (lock timeout) e o replay também passa pelo lock. A ADR-011 R1 calcula "~10 s por mensagem", mas não soma a fila dentro do lote: 10 mensagens × 2–5 s passam dos 30 s. As que expiram reaparecem para outra instância (correto pela inbox, mas gera replays, `receiveCount` alto, retries e risco do M4) e o `DeleteMessage` com receipt handle vencido pode falhar.

**Não reproduzido** (exigiria contenção sustentada ou visibilidade menor na fila de teste). **Sugestão:** estender a visibilidade (`ChangeMessageVisibility`) das mensagens que ainda esperam no lote, ou receber menos mensagens por grupo; medir `wager_processing_duration_seconds{source="sqs"}` somado por lote.

## M6 — Wallet sem dono por provider (Moderado, decisão do arquiteto)

**Onde:** `src/modules/auth/application/authorization.ts:14-21` (só confere `providerId` do corpo = token), `wager-policy.ts:365-367` (só confere `walletId`/`playerId`).

**O que acontece:** o token prova **quem** é o provider, mas nada liga a wallet a um provider. `provider-b` debita (BET) ou credita (WIN sem referência) qualquer wallet desde que saiba `walletId` + `playerId`.

**Reprodução** (`adversarial-http.test.ts`, último teste): wallet usada pelo provider-a, BET do provider-b → `201 PROCESSED`.

Pode ser intencional (uma wallet por player compartilhada por jogos de vários providers), mas não encontrei isso escrito na ADR-006 nem no ARCHITECTURE. Se não for, falta um vínculo wallet ↔ provider (ou player ↔ provider). Vale pelo menos uma linha em "Interpretações adotadas".

## B1 — Crédito que estoura `numeric(20,2)` vira FAILED/500 (Baixo)

**Onde:** `Money.from` aceita até 16 dígitos inteiros (`src/shared/money.ts:10`), mas o saldo é `numeric(20,2)` (18 dígitos). Um WIN que leva o saldo acima de 10^18 gera `22003` no `UPDATE`, que `classifyPersistenceError` trata como `INVARIANT` (`persistence-error.ts:165`) → `recordFailed`.

**Reprodução** (`adversarial-http.test.ts`, teste "WIN acima do teto"):

```
[review-a] WIN que estoura o saldo → 500 {"error":{"code":"INTERNAL_INVARIANT_VIOLATION",...},"transactionId":"…","idempotentReplay":false}
```

A tx fica `FAILED` para sempre (todo replay devolve 500). Valor irreal, mas é uma regra de negócio (limite de saldo) saindo como erro interno. **Sugestão:** checar o teto no domínio (`Wallet.credit`) e rejeitar com `failureCode` próprio (ex.: `BALANCE_LIMIT_EXCEEDED`), ou limitar a entrada.

## B2 — `MessageDeduplicationId` da DLQ sem restrição de caracteres (Baixo)

**Onde:** `sqs-wager.consumer.ts:234` usa `bodyMessageId`; o schema aceita qualquer string de 1–128 (`wager-message.ts:15`), enquanto `looseMessageId` (`:31`) só aceita ASCII visível. Na AWS real, `MessageDeduplicationId` só aceita alfanuméricos e pontuação: um `messageId` com espaço válido no schema faz o `SendMessage` da DLQ falhar e a mensagem só sai pelo redrive (sem `errorCode`). O LocalStack 4.14 aceitou (teste "messageId com espaço" → enviado à DLQ), então não reproduz aqui. **Sugestão:** usar a mesma regex `^[!-~]{1,128}$` no schema da mensagem.

## B3 — Suíte completa não hermética (Baixo, só testes)

Na rodada `bun run test` falharam 3 testes que passam isolados:
- `test/integration/health-timeout.test.ts:9-10` chama `docker compose -f docker-compose.test.yml pause postgres` sem `-p`: depende do nome de projeto padrão. Com outro projeto compose (como nesta revisão), o `pause` falha e o teste recebe 200. Sugestão: ler `COMPOSE_PROJECT_NAME`/aceitar `-p` por env.
- `test/integration/fault-injection.test.ts:37` e `test/concurrency/c6-two-publishers.test.ts:56`: o publisher sob teste pegou eventos que **não eram do teste** (7 e 50 ids a mais, criados depois do `isolateOutbox`). O `isolateOutbox` (`test/support/outbox.ts:7`) só estaciona as pendências que existem naquele instante; linhas novas criadas depois por outro processo entram no lote. Já está em "Aprendizados" que a outbox é única no banco de teste; a correção seria isolar por `aggregate_id` no próprio publisher de teste ou rodar esses arquivos em banco próprio.

## B4 — `/metrics` público (Baixo)

`src/modules/observability/metrics/metrics.controller.ts:8` é `@Public()` na mesma porta da API. Não vaza dinheiro, ids nem providerId (labels são só `kind`, `status`, `source`, `reason`), mas expõe volume e taxa de rejeição a qualquer cliente da API. Comum em ambiente interno; vale uma linha de limitação ou porta separada.

## B5 — `MEMORY.md` desatualizado (Baixo, doc)

"Estado atual" diz que o G6 aguarda merge e o G7 tem base `g6-observability`; o git mostra os dois na `main` (`2b6c947`, `c620567`). Registrado na entrada de Log desta revisão.

---

## O que foi atacado e resistiu

- **Dinheiro:** nenhum `number`/`parseFloat`/`toFixed` com dinheiro em `src/` (os `Number(` restantes são contagens e versões). `Money` em `bigint`, entrada estrita (`^(0|[1-9]\d{0,15})\.\d{2}$`), sem arredondamento.
- **Locks:** wallet `FOR UPDATE` como primeira leitura; worker trava wallet → tx → irmãs na mesma ordem (sem deadlock com o claim `SKIP LOCKED`, que não espera wallet). `UPDATE … WHERE version` + `uq_ledger_wallet_version` como segunda barreira.
- **Idempotência:** tabela da ADR-004 em `idempotency.ts`; `23505` nas chaves reexecuta uma vez; replays concorrentes da mesma key em 2 instâncias sem duplicar.
- **Reversão única:** `uq_tx_single_reversal` + `hasProcessedReversal` sob lock; REFUND ∥ ROLLBACK ∥ ROLLBACK-do-REFUND em 2 instâncias → 0 duplicadas.
- **Borda HTTP:** JSON malformado → 400 no envelope; corpo de 200 KB → 413 no envelope; key só com espaços → 400.
- **Fila:** `providerId: "internal"` → DLQ `VALIDATION_ERROR` na 1ª tentativa (domínio recusa antes do banco).
- **Shutdown:** `SIGTERM` com POST esperando o lock → resposta 201 e débito aplicado (workers param no `beforeApplicationShutdown`, ORM fecha depois).
- **Outbox:** só o `OutboxPublisher` publica, lendo linhas commitadas; `published_at` só com `Successful` do batch.
