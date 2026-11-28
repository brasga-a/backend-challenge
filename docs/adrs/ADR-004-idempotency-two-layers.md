# ADR-004: Idempotência em duas camadas persistentes

## Status
Accepted

## Context
FACT README §3: entrega at-least-once. §5.2: proibido cache em memória como garantia. §9: header `Idempotency-Key` é a fonte da verdade; payloadHash de JSON canônico; mesma key + payload diferente = conflito. §10: inbox por `(consumerName, messageId)`.

## Decision
1. **Inbox** (`PK consumer_name, message_id`), inserida na mesma transação SQL, **depois** do lock da wallet (ADR-001) — deduplica redelivery de transporte. `inbox_messages.payload_hash` é o **hash de envelope**: `sha256_hex(canonicalJson({idempotencyKey, ...campos de negócio}))`, para que troca de key com o mesmo `messageId` também seja detectada. Se a linha já existe: hash de envelope igual → replay pela tx (`providerId`, `idempotencyKey`); diferente → `IdempotencyConflict` (no consumer: permanente, DLQ com `errorCode=IDEMPOTENCY_CONFLICT`); hash igual mas tx ausente → `INTERNAL_INVARIANT_VIOLATION` (log error + métrica), nunca replay vazio. Todo caminho aceito que inseriu a inbox grava `processed_at` (inclusive replay por `messageId` novo).
2. **Transação de negócio** com `UNIQUE (provider_id, idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)` — deduplica a operação, venha de HTTP ou SQS.
3. `payloadHash = sha256_hex(canonicalJson(campos de negócio))`; canonicalJson = chaves ordenadas recursivamente, sem espaços, campos `undefined` omitidos.
4. Replay devolve o **estado persistido atual** da operação (`status`, `failureCode`, `result_balance_amount` + `result_balance_currency`), não recalculado. Rejeições também são persistidas e replayadas. Para estados terminais o resultado nunca muda; uma operação que respondeu 202 `PENDING_REFERENCE` e depois foi resolvida pelo worker devolve o estado resolvido com `idempotentReplay: true`. Mapeamento HTTP por estado: ADR-010.
5. Checagem feita **sob o lock da wallet** (ADR-001). Busca as duas chaves **separadamente** e decide:

   | `(providerId, idempotencyKey)` | `(providerId, externalTransactionId)` | Resultado |
   |---|---|---|
   | nenhuma | nenhuma | operação nova |
   | casa com A | casa com A (mesma linha) | hash igual → replay de A; hash diferente → 409 `IDEMPOTENCY_CONFLICT` |
   | casa com A | casa com B ≠ A | 409 `IDEMPOTENCY_CONFLICT` |
   | casa com A | nenhuma | hash igual → replay de A; diferente → 409 |
   | nenhuma | casa com B (key diferente) | 409 `IDEMPOTENCY_CONFLICT`, mesmo com hash igual |

6. Violação `23505` residual só é reexecutada se a constraint for `uq_tx_provider_key` ou `uq_tx_provider_external` (lida de `err.constraint`): **uma vez**, fora do `em.transactional()`, num `em.fork()` novo, recalculando tudo. `uq_tx_single_reversal` segue a ADR-007. Qualquer outro `23505` → `INTERNAL_INVARIANT_VIOLATION` (ADR-010). Métrica `idempotency_unique_retry_total{constraint}`.
7. `WALLET_NOT_FOUND` não persiste nada e **não reserva a key**: se a wallet for criada depois, o mesmo pedido é aplicado. No consumer SQS é erro de negócio terminal: ack + log `warn` com `providerId`/`idempotencyKey` + métrica `wallet_not_found_total{source}` (README §10).
8. `Idempotency-Key` é única por provider para sempre (contrato da API).

Riscos promovidos a esta Decision: R1, R2, R3, R6 (com ack em vez de DLQ), R8. Fast path de replay sem lock (R7) **não adotado** por ora (ver ADR-001).

## Alternatives considered
- **Tabela `idempotency_keys` separada com resposta HTTP serializada** — genérico, mas duplica estado da transação e não cobre SQS da mesma forma.
- **Só inbox** — não cobre a mesma operação vinda por HTTP e SQS, nem reenvio com novo `messageId`.
- **SQS FIFO dedup** — janela de 5 min, não é garantia (§5.3).

## Consequences
Reenvio de operação persistida devolve o estado persistido atual (idêntico para terminais); conflito detectado de forma determinística, inclusive na camada de transporte.

## Risk

**R1 — Inbox replaya sem comparar `payload_hash`** (nível: **grave**). No passo 1 do use case, se o `INSERT … ON CONFLICT DO NOTHING` não insere, a tx é carregada por `(providerId, idempotencyKey)` da mensagem *nova* e devolvida como replay. A coluna `inbox_messages.payload_hash` é gravada mas nunca comparada. Um mesmo `messageId` com payload diferente (bug do produtor, reaproveitamento de id) é silenciosamente engolido como replay da primeira operação, ou a busca não encontra nada e o código quebra com `null`. Isso viola INV-I02 (key/payload divergente nunca é replay) na camada de transporte.

*Suggest*: quando a inbox já existir, ler a linha (`SELECT payload_hash FROM inbox_messages WHERE …`) e comparar com o hash calculado: igual → replay pela tx; diferente → `IdempotencyConflict` (o consumer manda para a DLQ como PERMANENT com `errorCode=IDEMPOTENCY_CONFLICT`). Se o hash bate mas a tx não é encontrada, tratar como `INTERNAL_INVARIANT_VIOLATION` (log error + métrica), nunca como replay vazio. Adicionar teste de integração "mesmo messageId, payload diferente → DLQ, saldo intacto".

**R2 — Regra de "key OU externalId" ambígua entre documentos** (nível: **grave**). O passo 3 busca a tx por `(providerId, idempotencyKey)` **ou** `(providerId, externalTransactionId)` e diz "hash igual → replay". O ARCHITECTURE §6 diz que mesmo `externalTransactionId` com key diferente é **conflito**. Como a key não entra no hash, a implementação do design faria replay; a do ARCHITECTURE, 409. Pior: a busca pode retornar **duas linhas distintas** (a key casa com a tx A, o externalId com a tx B), e uma implementação ingênua pega a primeira e faz replay da operação errada.

*Suggest*: fixar a regra na Decision: (a) buscar as duas chaves separadamente; (b) se ambas existem e são linhas diferentes → 409; (c) se só a key casa → compara hash (igual = replay, diferente = 409); (d) se só o externalId casa (key diferente) → 409 `IDEMPOTENCY_CONFLICT`, mesmo com hash igual. Alinhar o passo 3 de `design/01-use-cases.md` com isso e cobrir os quatro casos com teste unitário do use case.

**R3 — Reexecução após `23505` ampla demais ou com estado sujo** (nível: **moderado**). "Violação `23505` residual → reexecuta uma vez" só é correto para `uq_tx_provider_key`/`uq_tx_provider_external`. Se o mapeamento olhar apenas o SQLSTATE, uma violação de `uq_tx_single_reversal` ou `uq_ledger_wallet_version` (que indicam bug ou corrida real) também é reexecutada e mascarada. Além disso, reexecutar no mesmo `EntityManager` do MikroORM reaproveita o Identity Map com entidades da tentativa abortada (wallet já debitada em memória), o que pode gerar replay com saldo errado ou novo erro.

*Suggest*: filtrar pelo nome da constraint do erro do `pg` (`err.constraint` em `uq_tx_provider_key`/`uq_tx_provider_external`); qualquer outro `23505` vira `INTERNAL_INVARIANT_VIOLATION`. A reexecução usa um `em.fork()` novo (Identity Map limpo) e recalcula tudo do zero. Métrica `idempotency_unique_retry_total{constraint}` e teste de concorrência com o mesmo externalId em duas wallets diferentes provando 1 aplicada + 1 conflito.

**R4 — Mudança do algoritmo de hash invalida o histórico** (nível: **moderado**). O hash depende do conjunto exato de campos de negócio e da canonicalização. Qualquer evolução (campo novo, outro formato de `money`, correção na ordenação) muda o hash de requisições antigas: um reenvio legítimo que atravessa um deploy passa a receber 409 em vez de replay, e o provedor é orientado a "não reenviar; investigar".

*Suggest*: versionar o algoritmo: gravar `payload_hash_version smallint NOT NULL DEFAULT 1` (ou prefixar `v1:` no valor) e, na comparação, recalcular o hash da requisição na versão gravada na tx existente. Registrar na ADR que o conjunto de campos do hash é contrato e só muda com nova versão.

**R5 — Canonicalização não normaliza representações equivalentes** (nível: **moderado**). Valores logicamente iguais geram hashes diferentes: UUIDs em maiúsculas vs minúsculas (`playerId`, `walletId`; o Postgres aceita os dois como o mesmo `uuid`), strings Unicode em NFC vs NFD em `roundId`/`gameId`, e `referenceExternalTransactionId` enviado como `null` ou `""` vs ausente (`null` é serializado, `undefined` é omitido). Resultado: 409 espúrios para reenvios que o provedor considera idênticos. Há também uma inconsistência menor: o comentário de `shared/canonical-json.ts` fala em ordenar "por code point", mas `Array.prototype.sort()` ordena por unidade UTF-16.

*Suggest*: normalizar no DTO, antes do hash: UUIDs em minúsculas (ou rejeitar fora do formato canônico), strings com `normalize('NFC')`, `null`/`""` em campos opcionais convertidos para `undefined` (ou rejeitados com `VALIDATION_ERROR`). Corrigir o comentário (ou a ordenação) para refletir UTF-16. Testes unitários de estabilidade do hash para cada caso.

**R6 — Wallet inexistente não é persistida: a resposta muda com o tempo** (nível: **moderado**). Risco já aceito: `WALLET_NOT_FOUND` devolve 422 sem gravar nada. Mas a idempotência "natural" só vale enquanto a wallet não existir. Se o operador cria a wallet depois, o mesmo `Idempotency-Key` passa a ser **aplicado** (201), contrariando "resposta idêntica em qualquer reenvio". No SQS, a mensagem recebe ack e some sem rastro no banco, o que dificulta auditoria.

*Suggest*: manter a decisão (não há wallet para o FK), mas (a) corrigir a Consequence para "idêntica para toda operação persistida"; (b) documentar no contrato que `WALLET_NOT_FOUND` não reserva a key; (c) no consumer, mandar a mensagem para a DLQ com `errorCode=WALLET_NOT_FOUND` em vez de ack simples, preservando o payload para reprocessamento manual; (d) log `warn` com `providerId`/`idempotencyKey` e métrica `wallet_not_found_total{source}`.

**R7 — Duplicatas disputam o lock da wallet e podem virar 503** (nível: **moderado**). Como a checagem de idempotência fica sob o lock (passo 2 antes do 3), uma rajada de reenvios da mesma operação serializa na wallet. Com `lock_timeout = 2s`, as últimas cópias de uma rajada grande (ou duplicatas chegando com a wallet quente) recebem `LOCK_TIMEOUT`/503 em vez do replay já disponível, o que gera mais reenvios e mais contenção.

*Suggest*: adicionar um *fast path* sem lock antes do passo 2: ler a tx por key/externalId; se existir com status **terminal** e hash igual, devolver o replay sem tocar na wallet (seguro porque terminais são imutáveis pelo trigger `forbid_terminal_change`). Se não existir, ou estiver em `PENDING_REFERENCE`, seguir o fluxo com lock. Medir com `idempotent_replays_total{path="fast|locked"}` e manter o teste C1 (50×) verde.

**R8 — Consequence "resposta idêntica" é imprecisa para PENDING_REFERENCE** (nível: **baixo**). Uma operação que respondeu 202 `PENDING_REFERENCE` e depois foi resolvida pelo worker devolve, no reenvio, o estado atual (200 `PROCESSED` ou 422 `REJECTED`). Isso é desejável, mas contradiz o texto da ADR e confunde quem testa esperando resposta byte a byte igual. O mesmo vale para 201 → 200 no replay.

*Suggest*: reescrever a Consequence: "o replay devolve o **estado persistido atual** da operação; para terminais, é sempre o mesmo resultado". Garantir que `result_balance_amount` seja gravado no momento da resolução pelo worker e adicionar teste de integração "202 → resolve → reenvio devolve PROCESSED com `idempotentReplay:true`".

**R9 — Keys são permanentes e a inbox cresce sem limite** (nível: **baixo**). `uq_tx_provider_key` vale para sempre: um provedor que reutilize uma key meses depois para uma operação nova recebe 409 eternamente. Já `inbox_messages` só cresce, embora só precise cobrir a janela em que o SQS pode reentregar (retenção máxima de 14 dias); com o tempo vira bloat e custo de vacuum.

*Suggest*: documentar no contrato da API que `Idempotency-Key` é única por provider para sempre (recomendar `{providerId}:{externalTransactionId}`, como já sugerido). Criar um job de retenção que remova da inbox linhas com `processed_at < now() - interval '30 days'` (acima da retenção do SQS e da DLQ). É seguro porque a deduplicação da operação continua garantida pelos UNIQUEs da transação.

**R10 — `providerId` de mensagens SQS não é autenticado** (nível: **baixo**). No HTTP, `token.provider_id` precisa ser igual a `body.providerId`; na fila, o `providerId` vem do corpo. Um produtor interno com bug (ou comprometido) pode gravar operações no espaço de keys de outro provider, "reservando" keys e externalIds alheios e causando 409 nas requisições legítimas dele.

*Suggest*: incluir um atributo de mensagem com a origem (ex.: `sourceProviderId`, definido pelo produtor autenticado via IAM) e validar contra `data.providerId`; divergência → DLQ PERMANENT. Enquanto isso não existir, registrar nesta ADR a premissa de canal confiável e logar o `providerId` de toda mensagem consumida.

**Decisão (D10):** limitação documentada (README §2: fila é canal interno confiável); só o log do `providerId` é obrigatório (ADR-011).

**R11 — Evidence não cobre os caminhos mais arriscados** (nível: **moderado**). A Evidence prova hash estável, key com payload divergente, 50× e redelivery, mas não prova: mesmo externalId com key diferente (R2), mesmo messageId com payload diferente (R1), o caminho de reexecução após `23505` (R3), nem as equivalências de canonicalização (R5). Pela regra das invariantes, "uma invariante sem prova não está cumprida".

*Suggest*: adicionar à Evidence e a `design/04-testing.md`: unit do use case para os quatro casos de R2; integração da inbox com payload divergente → DLQ; concorrência com o mesmo externalId em duas wallets (1 aplicada + 1 conflito, sem lançamento extra); unit de canonicalização com UUID maiúsculo, NFD e `null` em campo opcional.

## Revisit conditions
Provedores exigirem idempotência entre providers diferentes (hoje escopo é por provider).

## Evidence
Unit: hash canônico estável a ordem de chaves; key com payload divergente. Concorrência 1 (50×). Integração: inbox + redelivery.

## Confidence
Alta.
