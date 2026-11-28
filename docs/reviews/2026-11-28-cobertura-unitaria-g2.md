# Cobertura unitária das regras do G2

Experimento em 2026-11-28 sobre `test/g1-infra` em `b0e2fda`. Apliquei 75 alterações de comportamento, uma por execução, em uma cópia do código. Rodei `bun run test:unit` para cada alteração e restaurei o arquivo antes da próxima. Repeti a mesma matriz com 26 testes complementares.

| Suíte | Execução sem mutação | Linhas cobertas no relatório do Bun | Mutações detectadas |
|---|---:|---:|---:|
| Unitária original | 153 passam | 95,07% | 49 de 75 |
| Com os 26 testes complementares | 179 passam | 98,49% | 73 de 75 |

`bun run test:unit --coverage --reporter=dots` inclui no total os arquivos reportados pelo Bun, inclusive os fixtures. A matriz exercitou escala e precisão monetária, débito até zero e saldo insuficiente, consistência do ledger, efeitos de BET/WIN/LOSS/REFUND/ROLLBACK, reversão única e de valor igual, estados terminais, hash canônico, retry e eventos de integração.

## Comportamentos protegidos pelos testes complementares

| Regra | Regressão que passava na suíte original | Local |
|---|---|---|
| Abertura e contexto da carteira | Saldo inicial negativo com IDs de abertura gerava o tipo incorreto de erro. A política podia ignorar a divergência entre a wallet carregada e a wallet da aposta. | [Wallet.open](../../src/modules/wallet/domain/wallet.ts#L51), [WagerPolicy](../../src/modules/wagering/domain/wager-policy.ts#L39) |
| Referências | Comparações de player, carteira e moeda da referência podiam ser removidas. WIN e LOSS podiam aceitar referência a WIN, e ROLLBACK a outro ROLLBACK. Uma referência em `PENDING` podia ser rejeitada em vez de aguardar. | [Validação de contexto e estado](../../src/modules/wagering/domain/wager-policy.ts#L66), [kinds permitidos](../../src/modules/wagering/domain/wager-transaction.ts#L33) |
| Hash do payload | Trocar SHA-256 por SHA3-256 ou fixar o provider no cálculo passava. O teste complementar compara um digest SHA-256 calculado independentemente. | [Hash canônico](../../src/shared/canonical-json.ts#L40), [seleção de campos](../../src/modules/wagering/domain/wager-payload.ts#L24) |
| Validação e resultado | Uma referência só com espaços podia ser aceita, `FAILED` podia perder o código e `REJECTED` podia perder o saldo observado na moeda da carteira. | [Validação](../../src/modules/wagering/domain/wager-transaction.ts#L179), [rejeição e falha](../../src/modules/wagering/domain/wager-transaction.ts#L278) |
| Retry de referência | Alterações na base de 1 s, teto de 5 min, limite de 12 tentativas e TTL de 1 h passavam, assim como aceitar teto abaixo da base. | [ReferenceRetryPolicy](../../src/modules/wagering/domain/reference-retry-policy.ts#L14) |
| Mensageria | Eventos podiam enviar código de rejeição ou horário de retry incorreto. Inbox podia aceitar consumer vazio. Inbox e outbox podiam perder o estado terminal ao reidratar. | [Eventos](../../src/modules/messaging/domain/events/wagering-events.ts#L98), [inbox](../../src/modules/messaging/domain/inbox-message.ts#L23), [outbox](../../src/modules/messaging/domain/outbox-message.ts#L51) |

## Duas alterações ainda passam

- Ao retirar a validação explícita da moeda de `balanceAfter`, a igualdade monetária usada por `isBalanced()` ainda rejeita o lançamento com `InvalidLedgerEntryError`. [WalletLedgerEntry.create](../../src/modules/wallet/domain/ledger-entry.ts#L44)
- Ao retirar a checagem explícita de moeda de `Wallet.credit`, `Money.add` ainda rejeita a operação com `CurrencyMismatchError` em uma carteira consistente. [Wallet.credit](../../src/modules/wallet/domain/wallet.ts#L119) · [Money.add](../../src/shared/money.ts#L57)

A avaliação de idempotência neste experimento cobriu a comparação do hash no domínio. Os cinco casos de conflito e replay da ADR-004 dependem do caso de uso e da persistência previstos no G3. As garantias do banco, da fila e da concorrência exigem os testes dos gates correspondentes. [ADR-004](../adrs/ADR-004-idempotency-two-layers.md) · [Roadmap](../gates/roadmap.md)

O handoff mantém `test/unit/` congelado. Os 26 testes e as mutações foram executados em cópia temporária. O patch dos testes passou em `git apply --check` na branch experimental, e os testes passaram na checagem estrita do TypeScript. [Handoff](../gates/handoff.md#não-tocar)

## Testes complementares fora do domínio

Em `71eba63`, `/health/live` respondia 200. A alteração experimental `b0e2fda` fez a rota devolver 404 com os mesmos 153 testes unitários verdes. A chamada HTTP exercita o registro real da rota no Nest. [HealthController](../../src/modules/observability/health/health.controller.ts#L10) · [Evidência](../../MEMORY.md)

### G1 · Verificações já executadas

| Área | Cenário | Evidência do G1 |
|---|---|---|
| TypeScript | Compilar `src/`, `scripts/` e `migrations/` com `strict`. | **Automatizada** em `bun run typecheck`. |
| Configuração e boot | A app inicia com `.env.test`. Uma `DATABASE_URL` inválida ou `FAULT_INJECT` em produção faz o processo abortar. | **Manual no G1.5**, com `start:test` e execuções negativas do bootstrap. |
| Compose de testes e Keycloak | PostgreSQL e LocalStack saudáveis no projeto `wagering-test`, com portas isoladas e só serviços de infraestrutura. O Keycloak sobe sob o profile `auth`, com health na porta de gerenciamento e issuer de testes. | **Manual no G1.3–4**. No profile padrão subiram PostgreSQL e LocalStack. |
| Infra SQS | As três filas FIFO existem, a fila de entrada usa a DLQ com `maxReceiveCount=5` e repetir o init mantém a configuração. | **Manual no G1.4**, consultando as filas e seus atributos no LocalStack. |
| Migration 0001 | Aplicar, reverter até zero, reaplicar e verificar que um novo `up` fica sem trabalho pendente. | **Manual no G1.7–9**, via scripts de migration. |
| Constraints e guarda de banco | Validar as constraints e triggers da 0001 em PostgreSQL real, incluindo unicidade, aritmética e imutabilidade do ledger. O script de schema aborta com URL de outro banco, assim como o de migrations em `NODE_ENV=test`. | **22 checagens automatizadas** em `bun run test:schema`. A rejeição da URL incorreta foi conferida manualmente. |
| Health HTTP | `/health/live` e `/health/ready` respondem 200. Parar PostgreSQL ou LocalStack faz `/health/ready` devolver 503 com o diagnóstico da dependência. Após a recuperação, volta a 200. Pausar as duas dependências também produziu 503 com timeout. | **Manual no G1.6 e G1.9**. A sequência do Compose de dev foi `200 → 200 → 503 → 200 → 503 → 200`. |
| Imagem e três réplicas | Subir o Compose de dev, verificar que o serviço `migrate` termina com exit 0 e que as três réplicas respondem 200 em `/health/ready`. | **Manual no G1.2 e G1.9**, com `--scale app=3` e healthcheck do Compose. |

O log registra os comandos e os resultados dessas verificações. [Handoff do G1](../gates/handoff.md#critério-de-saída) · [Plano do G1](../plans/2026-11-28-plano-g1.md) · [Log do G1](../../MEMORY.md) · [Suíte de schema](../../test/schema/schema-check.sql)

### Fora do ciclo já implementado do G1

As três linhas marcadas G1 propõem automatizar verificações de infraestrutura que já existe. As linhas G3–G7 registram cenários dos gates seguintes. Os scripts `test:integration`, `test:concurrency` e `test:load` já constam no `package.json`, e as suítes correspondentes ainda aguardam implementação. [Scripts](../../package.json#L6) · [Roadmap](../gates/roadmap.md)

| Área | Testes complementares previstos ou propostos |
|---|---|
| G1 · **Automação de configuração e boot** | Exercitar `envSchema` com configuração válida, campos obrigatórios, `NODE_ENV`, limites de `PORT`, protocolo de `DATABASE_URL`, URL do SQS, três nomes `.fifo`, `LOG_LEVEL` e as quatro flags com `"true"`, `"false"`, ausência e valor inválido. Para `FAULT_INJECT`, aceitar os pontos conhecidos somente em `test` e rejeitar pontos desconhecidos. Checar o código de saída do bootstrap com env inválido. [Schema de env](../../src/config/env.schema.ts) |
| G1 · **Automação de health** | Subir o Nest e chamar a rota exata sem credenciais. Verificar que `/health/live` responde 200 com dependências indisponíveis. Validar status e corpo de `/health/ready` com ambas saudáveis, só PostgreSQL fora, só SQS fora, ambas fora e após a recuperação. Checar o timeout com dependências sem resposta e executar o smoke nas três réplicas. [Contrato HTTP](../spec/03-api.md) · [Timeout](../design/03-observability.md#health) |
| G1 · **Automação da sequência de infraestrutura** | Automatizar a sequência `migration:up → test:schema → migration:down → migration:up`, o bloqueio de URL de outro banco, a verificação das filas e redrive e o boot do Compose. Reaproveitar as 22 checagens SQL já automatizadas. [Plano do G1](../plans/2026-11-28-plano-g1.md) |
| G3 · **Banco e preparação da suíte de integração** | Validar `up` e `down` da migration 0002, `result_balance_currency` e a referência resolvida das reversões. Fazer round-trip de `Money` com `9999999999999999.99` nos mappers. Validar o preload do Compose isolado e o `assertLedgerConsistent` com abertura positiva, primeira movimentação após abertura em zero e carteira vazia. [Roadmap G3](../gates/roadmap.md) · [ADR-008](../adrs/ADR-008-test-environment-docker-compose.md) |
| G3 · **API, transação e idempotência** | Testar abertura e duplicidade de carteira, consultas e cursor do ledger, validação de entrada, envelope e status por estado. Cobrir os cinco cruzamentos entre `idempotencyKey` e `externalTransactionId`, hash divergente, replay do saldo e moeda persistidos, `WALLET_NOT_FOUND` sem reservar a chave e retry de violação das constraints previstas. Injetar falha antes do commit e verificar o rollback da transação financeira. [Spec HTTP](../spec/03-api.md) · [ADR-004](../adrs/ADR-004-idempotency-two-layers.md) · [ADR-010](../adrs/ADR-010-error-contract.md) |
| G3 · **Classificação de erros de persistência** | Como teste unitário, verificar os códigos de banco que geram falha transitória ou violação de invariante. Em integração, conferir 503 com `Retry-After` em caso transitório e 500 com `FAILED` auditável em transação separada para violação de invariante. [ADR-010](../adrs/ADR-010-error-contract.md) |
| G3 · **Concorrência C1–C3** | **C1** envia a mesma BET 50 vezes e espera um lançamento e 49 replays. **C2** disputa `100.00` com duas apostas de `80.00` e espera uma rejeição, um débito e saldo `20.00`. **C3** exercita carteiras em paralelo e mantém a carteira A travada em outra conexão até que a carteira B conclua. [Design de testes](../design/04-testing.md#concorrência-paralelismo-real) |
| G4 · **Consumer, inbox e DLQ** | Reentregar a mesma mensagem e comprovar um único débito e ack após commit. Testar envio à DLQ com o mesmo `messageId` e hash ou chave divergente, JSON ou payload inválido e falhas permanentes como `FAILED`. Verificar que falha no envio à DLQ preserva a mensagem original, que falhas transitórias fazem retry e chegam à DLQ após cinco recebimentos, que `WALLET_NOT_FOUND` recebe ack sem reserva e que o `SIGTERM` drena ou libera o trabalho em voo. [ADR-004](../adrs/ADR-004-idempotency-two-layers.md) · [ADR-011](../adrs/ADR-011-sqs-consumer.md) |
| G4 · **Publisher e worker** | Verificar sucesso parcial de `SendMessageBatch`, marcação só das entradas confirmadas e republicação com `eventId` estável após crash. Conferir o envelope publicado e a ausência de `WalletBalanceChanged` em LOSS e rejeições. Testar referência que chega atrasada, backoff, expiração por limite ou TTL, lease revalidado e corrida entre REFUND e ROLLBACK sobre a mesma referência, incluindo o caminho pelo worker. [ADR-005](../adrs/ADR-005-outbox-skip-locked.md) · [ADR-007](../adrs/ADR-007-single-reversal-per-reference.md) · [ADR-009](../adrs/ADR-009-pending-reference-retry.md) · [Eventos v1](../spec/04-messaging.md) |
| G4 · **Concorrência e recuperação C4–C8** | **C4** distribui HTTP e SQS sobre a mesma carteira em três processos. **C5** mata uma instância após commit e antes do ack, depois confere a reentrega sem novo débito. **C6** roda dois publishers concorrentes e conta eventos por `eventId`. **C7** envia reversão antes da referência e verifica a resolução pelo worker. **C8** reinicia todos os processos com mensagens em voo e outbox pendente e confirma a drenagem. [Design de testes](../design/04-testing.md#concorrência-paralelismo-real) |
| G5 · **Autenticação e autorização** | Usar tokens emitidos pelo Keycloak real e verificar 401 com token ausente ou inválido, 403 por papel ou `provider_id` incompatível, 404 para transação de outro provider e acesso permitido por papel. Rodar os fluxos aplicáveis do G3/G4 com tokens válidos e verificar que health e métricas ficam acessíveis sem token quando as rotas e os guards estiverem ativos. [Spec de auth](../spec/05-auth.md) · [ADR-006](../adrs/ADR-006-keycloak-client-credentials.md) |
| G6 · **Observabilidade e reconciliação** | Verificar propagação de IDs de correlação e redação de dados sensíveis nos logs. Conferir aumento de 49 em `idempotent_replays_total` após C1 e detectar divergência forjada com `consistent:false` e incremento de `reconciliation_mismatch_total`, restaurando a fixture ao final. [Design de observabilidade](../design/03-observability.md) · [Roadmap G6](../gates/roadmap.md) |
| G7 · **Suíte completa e carga** | Executar `bun test` com a infraestrutura de testes recriada e as suítes de integração e concorrência disponíveis. A carga opcional compara distribuição entre carteiras com contenção em uma carteira. O relatório registra ambiente, metodologia, throughput, p50/p95/p99, erros, lock timeouts e lag da outbox. [Roadmap G7](../gates/roadmap.md) · [Design de carga](../design/04-testing.md#carga-testload) |

Os testes de integração e concorrência usam PostgreSQL e SQS reais no Compose de testes. Cada caso termina com `assertLedgerConsistent` para as carteiras que exercitou. [Regras do repositório](../../AGENTS.md) · [Design de testes](../design/04-testing.md#helper-universal)
