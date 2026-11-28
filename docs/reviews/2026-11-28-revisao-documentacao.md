# Revisão da documentação do Distributed Wagering Processor

- **Autor** — Codex (OpenAI)
- **Data** — 28 de novembro de 2026
- **Escopo** — README do desafio, arquitetura, ADRs 001–008, invariantes, specs, designs e gates do checkout. Consultei o domínio e o SQL versionado para conferir as garantias que esses documentos atribuem a eles.

## Situação do projeto

O domínio e o SQL inicial já existem. O handoff registra o G2 (domínio) como fechado e o G1 (infraestrutura) como a fatia atual. API de negócio, persistência dos fluxos, processamento SQS e testes de integração e concorrência ainda são etapas previstas. [Handoff](../gates/handoff.md#L5)

A documentação descreve `Money` exato, lock por wallet, idempotência persistente, ledger imutável e publicação a partir de uma outbox após o commit financeiro. As prioridades desta revisão são definir a topologia do Compose de testes antes de fechar o G1, alinhar o contrato de idempotência antes do G3 e fechar a semântica de publicação e retry antes do G4. [README, §§4–5](../../README.md#L65) · [README, §§10–11](../../README.md#L540) · [Índice das ADRs](../adrs/README.md)

A revisão aplica a ordem de autoridade do projeto. `BLOCKER` indica uma decisão pendente que afeta a fatia atual, `MAJOR` indica risco para uma garantia ou critério de aceite e `MINOR` indica um ajuste editorial ou de rastreabilidade. As sugestões abaixo ficam para decisão e incorporação nos documentos de origem. [Ordem de autoridade](../README.md#L16)

## G1 — Infraestrutura

### R01 · BLOCKER · O Compose de testes tem duas topologias

O handoff lista `app` junto aos dois arquivos Compose. A ADR-008, ainda `Proposed`, descreve um Compose de testes só com dependências e processos da aplicação no host. O design já conta com `Bun.spawn` para controlar as instâncias e as falhas. O README exige serviços reais em containers e três instâncias simultâneas, deixando a topologia da aplicação a cargo do candidato. [Handoff](../gates/handoff.md#L16) · [ADR-008](../adrs/ADR-008-test-environment-docker-compose.md#L3) · [Design de testes](../design/04-testing.md#L27) · [README, §13](../../README.md#L682)

**Sugestão.** O arquiteto deve registrar a topologia no handoff e definir o status da ADR-008. A proposta de infraestrutura isolada no Compose de testes e instâncias via `Bun.spawn` preserva o controle exigido por C4, C5 e C8. Se aprovada, usar o Compose de desenvolvimento com `app` escalável para o smoke e explicitar qual projeto, banco e perfil cada comando de teste ou rollback usa.

### R02 · MAJOR · Os critérios de saída do G1 pedem evidências diferentes

O handoff exige readiness 200 após reaplicar a migration. O checklist do G1 também exige liveness 200 e readiness 503 sem PostgreSQL. O contrato exige 503 quando PostgreSQL **ou** SQS estiver indisponível. O script `test:schema` invoca `psql` por `DATABASE_URL`, e o comando ainda depende dessa ferramenta e do destino escolhido. [Handoff](../gates/handoff.md#L30) · [Gate G1](../gates/README.md#L29) · [API, health](../spec/03-api.md#L73) · [Scripts do projeto](../../package.json#L5) · [README, §9](../../README.md#L529)

**Sugestão.** Registrar uma sequência única de evidência para subir os serviços, aplicar e verificar a migration, executar `down` e `up` em banco descartável e verificar liveness e readiness. Derrubar cada dependência separadamente deve produzir readiness 503, com recuperação para 200. Documentar de onde `psql` é executado e como o banco de teste é selecionado.

## G3 — Persistência e HTTP

### R03 · MAJOR · A busca por key ou external ID pode classificar o resultado errado

O design devolve replay se a busca por `idempotencyKey` **ou** `externalTransactionId` encontrar hash igual. A arquitetura determina conflito quando o external ID é reutilizado com outra key. Como a key fica fora do hash, a regra do design produz replay nesse cenário. As chaves também podem apontar para duas linhas diferentes. A ADR-004 já registra ambos os casos como risco. [Design do use case](../design/01-use-cases.md#L28) · [Arquitetura, §6](../../ARCHITECTURE.md#L105) · [ADR-004, R2–R3](../adrs/ADR-004-idempotency-two-layers.md#L30) · [README, §9](../../README.md#L500)

**Sugestão.** Levar a regra à seção `Decision` da ADR e à tabela do use case. Sob o lock da wallet, identificar os matches das duas chaves de forma inequívoca. Replay exige a mesma key e hash da operação, com as chaves convergindo para a mesma linha. External ID com outra key, duas linhas distintas ou hash divergente resultam em `409 IDEMPOTENCY_CONFLICT`. Especificar que o retry das duas constraints de idempotência ocorre após rollback, uma vez, em novo fork. Provar o caso concorrente entre wallets e a colisão cruzada das chaves. [ADR-002, R8](../adrs/ADR-002-mikroorm.md#L50)

### R04 · MAJOR · Falta um contrato de resposta por estado e tipo de rejeição

A tabela HTTP fixa replay em 200, enquanto a arquitetura distingue replay processado de rejeição persistida em 422. O envelope de erro diz valer para todos os endpoints, mas o exemplo de 422 é um resultado com `transactionId`. Ele também abrange `WALLET_NOT_FOUND`, para o qual o design não cria transação. `PENDING_REFERENCE` pode mudar após o primeiro 202, e `FAILED` consta na máquina de estados sem mapeamento para replay. [Spec HTTP](../spec/03-api.md#L6) · [Arquitetura, §§7–8](../../ARCHITECTURE.md#L124) · [Arquitetura, §12](../../ARCHITECTURE.md#L228) · [ADR-004, R6 e R8](../adrs/ADR-004-idempotency-two-layers.md#L46) · [README, §§7 e 9](../../README.md#L377)

**Sugestão.** Publicar uma tabela com status HTTP, formato do corpo, `failureCode`, `retryable`, `balance` e `idempotentReplay` por estado e por erro sem transação. Explicitamente definir o replay após `202 → PROCESSED/REJECTED`, a resposta para `FAILED` e o comportamento da key após `WALLET_NOT_FOUND`. Para terminais persistidos, testar que um movimento posterior na wallet preserva o resultado original no replay.

### R05 · MAJOR · O replay de `CURRENCY_MISMATCH` precisa preservar a moeda do saldo

Na rejeição, `settleWager()` grava o saldo da wallet no resultado de domínio. Quando o motivo é `CURRENCY_MISMATCH`, a moeda desse saldo é diferente da moeda da operação. O SQL tem `result_balance_amount` e a coluna `currency` da operação. Reidratar o saldo com a moeda da operação produziria um `MoneyProps` diferente do resultado original. [Liquidação de domínio](../../src/modules/wagering/domain/wager-settlement.ts#L90) · [SQL de transações](../../migrations/sql/0001_initial.up.sql#L45) · [Spec HTTP](../spec/03-api.md#L53) · [Invariantes INV-F08 e INV-I03](../invariantes/README.md#L18)

**Sugestão.** Especificar no contrato de persistência a fonte da moeda do saldo. Com o schema atual, documentar a leitura da moeda estável da wallet e reidratar o valor a partir do montante persistido. Adicionar um teste que rejeite uma operação em USD numa wallet BRL e confira valor e moeda tanto na resposta original quanto no replay.

### R06 · MAJOR · A ordem de persistência conflita com a FK do ledger

O pseudocódigo insere o lançamento no passo 5 e a nova transação no passo 6. A FK de `wallet_ledger_entries.transaction_id` é imediata. O mesmo desenho duplica a liquidação que o handoff manda reaproveitar com `settleWager()`. No fluxo de abertura, o design lista só `WalletBalanceChanged`, embora o README peça `WagerTransactionProcessed` para qualquer transação aplicada. [Design do use case](../design/01-use-cases.md#L35) · [SQL do ledger](../../migrations/sql/0001_initial.up.sql#L92) · [Handoff G3](../gates/handoff.md#L33) · [Design de abertura](../design/01-use-cases.md#L84) · [README, §11](../../README.md#L596)

**Sugestão.** Descrever a liquidação como cálculo puro via `settleWager()` e explicitar as dependências de escrita no SQL ou no flush. A linha da transação precisa existir antes do INSERT do ledger. Documentar os dois eventos da `OPENING` positiva e a ausência de movimentação na abertura com zero. Provar atomicidade com falha antes do commit.

### R07 · MAJOR · O índice parcial não cobre toda reversão `PROCESSED`

A ADR-007 e a INV-F09 prometem uma única reversão por referência, inclusive quando se misturam REFUND e ROLLBACK. O CHECK exige apenas a referência externa. O índice usa `reference_transaction_id`, que é anulável, e aceita múltiplos valores `NULL`. A prova atual testa duas reversões com ID interno preenchido. [ADR-007, decisão e R3](../adrs/ADR-007-single-reversal-per-reference.md#L9) · [SQL das constraints](../../migrations/sql/0001_initial.up.sql#L62) · [Teste do schema](../../test/schema/schema-check.sql#L76) · [README, §§5 e 7](../../README.md#L88)

**Sugestão.** Submeter ao arquiteto um CHECK que exija a referência interna para REFUND e ROLLBACK `PROCESSED`, com migration reversível autorizada e teste de inserção sem o ID. Fixar em um só lugar como a violação de `uq_tx_single_reversal` é traduzida. Na evidência, incluir REFUND e ROLLBACK concorrentes para a mesma BET. Apresentar a regra mais estrita que a redação de §7, item 4, como interpretação adotada. A sugestão da ADR sobre bloquear reversões de rodadas já liquidadas merece decisão de negócio própria. [ADR-007, R1–R2 e R7](../adrs/ADR-007-single-reversal-per-reference.md#L20)

### R08 · MAJOR · A precisão do mapper e dos agregados precisa de um contrato único

A decisão da ADR-002 descreve um custom `Type` para `Money` em duas colunas, enquanto o risco R6 reconhece o limite de um `Type` por coluna e propõe colunas string com conversão no mapper. A spec cita `fromMinor`, mas o domínio expõe `Money.fromStored`. A reconciliação precisa tratar a soma vazia e os limites de faixa dos agregados e do saldo materializado, registrados como riscos na ADR-003. [ADR-002, decisão](../adrs/ADR-002-mikroorm.md#L9) · [ADR-002, R6](../adrs/ADR-002-mikroorm.md#L42) · [Spec de domínio](../spec/01-domain.md#L6) · [Money](../../src/shared/money.ts#L43) · [ADR-003, R2–R4](../adrs/ADR-003-money-bigint-strict-scale.md#L25)

**Sugestão.** Consolidar o caminho `numeric → string → Money.fromStored` no contrato do mapper, com `toJSON().amount` na escrita. Definir com o arquiteto o tratamento de saldo acima da faixa persistível e a representação exata dos agregados, inclusive zero e diferenças negativas. Cobrir ida e volta de valor grande e reconciliação de wallet vazia.

## G4 — Mensageria e falhas

### R09 · MAJOR · A deduplicação da inbox perde a identidade do primeiro processamento

No conflito da inbox, o design consulta a transação pela key da mensagem recebida e devolve replay sem comparar o hash gravado. Um `messageId` reutilizado pode apontar para outra operação. Como a key fica fora do hash de negócio, comparar só o hash ainda deixa aberta a troca de key para o mesmo conteúdo. O replay de negócio com um `messageId` novo também retorna antes de marcar `processed_at`, embora deixe a nova linha de inbox commitada. [Design do use case](../design/01-use-cases.md#L19) · [Spec de mensageria](../spec/04-messaging.md#L11) · [ADR-004, R1](../adrs/ADR-004-idempotency-two-layers.md#L26) · [README, §10](../../README.md#L570)

**Sugestão.** Definir a identidade original da mensagem para comparação, incluindo a key, e o vínculo com a transação ou o resultado persistido. Tratar divergência como conflito permanente de mensageria. Completar a linha de inbox em todo caminho aceito que a tenha inserido, inclusive replay por nova mensagem. Cobrir redelivery idêntico, mesmo `messageId` com conteúdo ou key alterados, e a mesma operação recebida por HTTP e SQS com IDs de mensagem diferentes.

### R10 · MAJOR · Ack, DLQ e falhas permanentes têm caminhos incompletos

O design dá ack a `WALLET_NOT_FOUND` embora o use case lance erro e reverta a inbox. Para erro permanente, a sequência envia à DLQ e executa `DeleteMessage`, sem detalhar a falha ou a confirmação ambígua do envio. O design do use case também menciona `FAILED`/500 após erro de constraint sem indicar como persistir `FAILED` depois do rollback. O README exige distinguir negócio, transitório e permanente e confirmar o processamento após commit. [Design do consumer](../design/02-messaging.md#L11) · [Design do use case](../design/01-use-cases.md#L51) · [INV-M04](../invariantes/README.md#L59) · [ADR-004, R6](../adrs/ADR-004-idempotency-two-layers.md#L46) · [README, §10](../../README.md#L570)

**Sugestão.** Registrar uma tabela de destino por falha, com estado persistido, efeito na inbox, ack, retry e DLQ. Se mantido o envio explícito à DLQ, fazer `DeleteMessage` só após confirmação do envio e documentar a identidade e os metadados da mensagem na fila FIFO. Decidir a trilha de auditoria de `WALLET_NOT_FOUND` e em quais caminhos `FAILED` é gravado em uma transação nova. Testar falha no envio à DLQ e erro de banco antes do commit.

### R11 · MAJOR · O publisher precisa tratar falha parcial do batch por evento

O algoritmo descreve `published_at` ou retry para o batch como um todo. A ADR-005 registra que uma resposta bem-sucedida do SQS pode conter entradas em `Failed`. Marcar todas com `published_at` perderia eventos confirmados. O C6 cobre disputa de claim, e o C8 cobre restart geral. Nenhum dos dois explicita sucesso parcial ou o crash entre a aceitação pelo SQS e a atualização da outbox. [Design do publisher](../design/02-messaging.md#L35) · [ADR-005, risco de falha parcial](../adrs/ADR-005-outbox-skip-locked.md#L34) · [Design de testes](../design/04-testing.md#L35) · [README, §11](../../README.md#L582)

**Sugestão.** Registrar na decisão e no pseudocódigo que apenas eventos confirmados individualmente recebem `published_at`. Falhas e resultados ambíguos permanecem elegíveis para retry com o mesmo `eventId`. Provar sucesso parcial, retomada por outra instância após commit financeiro e duplicata segura no crash após envio. Manter explícito que a ordem por agregado é aproximada, como na ADR-005, e informar o uso de `walletVersion` aos consumidores. [ADR-005, consequências](../adrs/ADR-005-outbox-skip-locked.md#L17) · [Spec de eventos](../spec/04-messaging.md#L27)

### R12 · MAJOR · O worker de referências precisa revalidar a reivindicação e o limite

O worker usa `next_attempt_at` como lease, mas só revalida o status após travar a wallet. Um lote atrasado pode processar um ID que outra instância já reagendou. O pseudocódigo também aplica o limite quando a referência está ausente, embora uma referência existente ainda pendente também possa produzir `WAIT_REFERENCE`. O domínio já aplica a política de esgotamento nesse resultado. [Design do worker](../design/01-use-cases.md#L65) · [Política de referência](../../src/modules/wagering/domain/wager-policy.ts#L66) · [Liquidação de domínio](../../src/modules/wagering/domain/wager-settlement.ts#L100) · [README, §7.1](../../README.md#L391)

**Sugestão.** Definir como confirmar a reivindicação atual sob lock e ignorar trabalho vencido ou substituído. Descrever o tratamento de `WAIT_REFERENCE` via `settleWager()` e deixar explícito o que ocorre se uma referência válida aparecer depois do TTL, antes de o worker registrar o estado terminal. Testar dois workers com expiração de lease e uma dependência que permanece pendente até o limite.

### R13 · MAJOR · Os schemas v1 dos eventos estão fora de sincronia

A spec lista `referenceTransactionId` como opcional em `WagerTransactionProcessed`. A classe serializa esse campo como `null` quando ausente e inclui `playerId`, `roundId` e `gameId`. A classe de `WagerTransactionPendingReference` também inclui `walletId` e `kind`. O contrato v1 é relevante para consumidores downstream. [Spec de eventos](../spec/04-messaging.md#L29) · [Classes dos eventos](../../src/modules/messaging/domain/events/wagering-events.ts#L41) · [Payload de pendência](../../src/modules/messaging/domain/events/wagering-events.ts#L117) · [README, §11](../../README.md#L605)

**Sugestão.** Alinhar a spec com a forma serializada dos eventos do G2, com exemplos JSON válidos e indicação de campo obrigatório, nulo ou omitido. Usar as fixtures de serialização para conferir os quatro contratos v1.

## G5–G7 — Autorização, evidência e entrega

### R14 · MAJOR · Falta fechar o acesso de leitura dos provedores e o cenário sem G5

O guard de ownership cobre a submissão e a consulta por provider. As rotas por UUID de wallet, ledger e transação aceitam qualquer `provider` no papel, sem política de leitura por dono. A ADR-006 registra o problema. O plano também permite cortar G5, mas o design de testes prevê tokens reais e o README exige um ponto de extensão explícito no código se a autenticação ficar fora. [Spec HTTP](../spec/03-api.md#L27) · [Spec de auth](../spec/05-auth.md#L12) · [ADR-006, R5](../adrs/ADR-006-keycloak-client-credentials.md#L46) · [Ordem dos gates](../gates/README.md#L20) · [README, §2](../../README.md#L30)

**Sugestão.** Especificar a política por rota antes do G5. Para a consulta de transação por UUID, exigir ownership do provider. Para wallet e ledger compartilhados entre provedores, decidir entre acesso de operador e uma visão limitada. Cobrir dois provedores e um operador. Documentar como os gates G3/G4 executam antes da integração com Keycloak. Se G5 for cortado, registrar o desenho e o ponto de extensão exigidos no enunciado.

### R15 · MAJOR · A evidência de paralelismo e reconciliação precisa de asserções mais precisas

C3 dispara operações em paralelo, mas sua asserção só verifica a consistência final e também passaria com um lock global. O helper exige versões de ledger começando em 1, mas uma wallet aberta com zero só tem o primeiro lançamento na versão 2. O cenário de divergência forjada do G6 também precisa explicar como terminar com `assertLedgerConsistent`. [Design de testes](../design/04-testing.md#L17) · [INV-C02](../invariantes/README.md#L30) · [Domínio de abertura](../../src/modules/wallet/domain/wallet.ts#L51) · [Gate G6](../gates/README.md#L59) · [README, §§8 e 13](../../README.md#L403)

**Sugestão.** Para C3, segurar a wallet A e demonstrar que B conclui antes de liberar A, com sincronização explícita. No helper, validar cadeia, continuidade e versão final com e sem `OPENING`, inclusive wallet vazia. No teste negativo de reconciliação, verificar a divergência, restaurar os dados da fixture e aplicar a asserção final. Para o contador de 49 replays do G6, medir o delta da série `source` do teste, com instâncias isoladas ou soma explícita das instâncias.

### R16 · MINOR · A matriz de avaliação mistura requisitos, decisões e evidência

A matriz marca carga como requisito de §14, que a apresenta como diferencial opcional. Ela também diz `key+payload ≠ conflito`, invertendo a regra de payload divergente. O índice de gates deixa G0/G2 com checkboxes abertos enquanto o handoff os fecha, e o G7 usa `docker compose down -v` sem explicitar o projeto de teste. O README atual contém o enunciado, e o setup pedido pelo avaliador ainda está planejado para a entrega. [Matriz de cobertura](../gates/validation-checklist.md#L14) · [Gates](../gates/README.md#L24) · [Gate G7](../gates/README.md#L63) · [Handoff](../gates/handoff.md#L5) · [README, §14](../../README.md#L720)

**Sugestão.** Corrigir a linha de idempotência, marcar carga como opcional e apontar o estado e a evidência de cada gate para uma fonte única. No G7, explicitar instalação, migrations, credenciais de dev, smoke com três instâncias e a suíte limpa contra o projeto de testes. Manter o enunciado identificável ao acrescentar o guia de execução ao README.

### R17 · MINOR · Texto de schema, nomenclatura e referências precisam de revisão editorial

A spec de banco dá precedência ao SQL versionado, mas sua lista de diferenças omite validações e índices do SQL. A INV-S02 e a spec usam o nome `ck_tx_rejected_has_code`, enquanto a migration usa `ck_tx_failure_code`. A INV-F10 cita `§7.2` para a regra de vínculo da referência, que fica no item 2 de §7. O Design 01 abre com o título `Spec 03`, já usado pelo contrato HTTP. [Spec de banco](../spec/02-database.md#L3) · [SQL inicial](../../migrations/sql/0001_initial.up.sql#L38) · [Invariantes](../invariantes/README.md#L18) · [README, §7](../../README.md#L377) · [Design 01](../design/01-use-cases.md) · [Spec 03](../spec/03-api.md)

**Sugestão.** Resumir as garantias na spec com links ao SQL, mantendo os nomes reais das constraints e distinguindo `§7, item N` de `§7.N`. Corrigir o título do Design 01 e registrar os achados desta revisão no checklist de acompanhamento dos gates.

## Verificações executadas

| Comando | Evidência |
|---|---|
| `bun run test:unit` | 153 passaram, 0 falharam, 6 arquivos |
| `bun run check:domain-purity` | `domain purity: OK (17 files)` |
| `docker compose config --quiet` | Código 1, `no configuration file provided: not found` |

A validação do SQL em PostgreSQL 16 consta no handoff. Nesta revisão, conferi a migration e o teste de schema por leitura. A execução de migration, schema e readiness do G1 e as suítes de integração e concorrência permanecem pendentes neste checkout. [Handoff](../gates/handoff.md#L5)
