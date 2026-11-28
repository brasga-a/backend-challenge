# ADR-008: Ambiente de testes com Docker Compose dedicado

## Status
Accepted

## Context
FACT README §13: testes de integração e concorrência contra **PostgreSQL e LocalStack/MiniStack reais em containers**; ≥3 processos simultâneos; crash depois do commit e antes do ack; reinício com consistência final. §14: "testes que substituem completamente PostgreSQL e SQS por mocks" é eliminatório; determinismo pesa na nota de Testes. §4: orquestração local por Docker Compose. ARCHITECTURE §15 já usa um `docker-compose.test.yml`; `design/04-testing.md` assume `docker compose -f docker-compose.test.yml up -d --wait`, filas com sufixo por execução e banco migrado uma vez. ADR-006 R1/R2: healthcheck do Keycloak na porta `9000` e `iss` dependente da URL de emissão. G1 (`gates/handoff.md`) pede `docker-compose.yml` e `docker-compose.test.yml` com healthchecks e `depends_on: service_healthy`.

## Decision
Um arquivo **`docker-compose.test.yml` separado** do de desenvolvimento, só com infraestrutura; a aplicação sob teste roda **no host** via `Bun.spawn`, iniciada pelos próprios testes.

- **Projeto isolado**: `name: wagering-test` no arquivo (equivale a `-p wagering-test`), volumes e rede próprios; nunca compartilha estado com o `docker compose up` de desenvolvimento.
- **Portas deslocadas** para não colidir com o ambiente de dev: PostgreSQL `55432`, LocalStack `14566`, Keycloak `18080` (HTTP) e `19000` (gerenciamento). Valores em `.env.test`, carregado pelos testes; nenhum default aponta para as portas de dev.
- **Serviços e healthchecks**:
  - `postgres:16.x-alpine` (tag de patch fixa), dados em `tmpfs`, `pg_isready -U wagering -d wagering_test`.
  - `localstack/localstack:<versão fixa>` só com `SERVICES=sqs`; `infra/localstack/init-sqs.sh` em `ready.d` cria as filas base; healthcheck em `GET /_localstack/init/ready` exigindo os scripts `ready` concluídos (não apenas `/_localstack/health`).
  - `quay.io/keycloak/keycloak:26.x` com `start-dev --import-realm`, `KC_HEALTH_ENABLED=true`, `KC_HOSTNAME=http://localhost:18080`; healthcheck pelo shell da imagem em `localhost:9000/health/ready`, `start_period: 60s`. Ficou no profile `auth` até o G5; a partir do G5 sobe sempre com o compose de testes, porque toda a suíte usa tokens reais (plano do G5, D3, aprovado em 2026-11-28).
- **Sem serviço `app`** no Compose de teste: C4 (3 instâncias), C5 (`FAULT_INJECT=crash_after_commit_before_ack`) e C8 (restart) precisam matar e subir processos com env distintos, o que é direto com `Bun.spawn` e lento/indireto com `docker compose restart`. Como app e testes rodam no host, o `iss` dos tokens é sempre `http://localhost:18080/realms/wagering` (ADR-006 R2).
- **Bootstrap único por execução** via `bunfig.toml` (`[test] preload = ["./test/support/setup.ts"]`): lê `.env.test`, verifica que as portas respondem (falha com mensagem clara "rode `docker compose -f docker-compose.test.yml up -d --wait`"), roda `migration:up` uma vez e cria as filas da execução (`wager-transactions-<runId>.fifo`, DLQ com redrive `maxReceiveCount=5`, `wagering-events-<runId>.fifo`) com `VisibilityTimeout` curto configurável (`SQS_VISIBILITY_TIMEOUT_S`). Ao final, apaga as filas do `runId`.
- **Isolamento por dados, não por reset**: cada teste cria suas wallets com `playerId`/`walletId` aleatórios e faz asserções **escopadas** a elas; asserções globais ("outbox vazia") filtram por `aggregate_id` do teste. O banco não é truncado entre arquivos.
- **Ciclo de vida**: localmente os containers ficam de pé entre execuções (rápido); em CI e no critério do G7, `docker compose -f docker-compose.test.yml down -v && … up -d --wait && bun test` do zero.

## Alternatives considered
- **Reusar o `docker-compose.yml` de dev** — um comando a menos, mas `migration:down` do teste de schema e as filas de teste mexem no banco e nas filas que o desenvolvedor está usando; resultados dependem do estado manual do ambiente.
- **Testcontainers** — container por suíte, isolamento forte; porém depende do socket Docker a partir do Bun (compatibilidade menos madura que no Node), sobe Keycloak/LocalStack várias vezes por execução e destoa do "Docker Compose" pedido no §4.
- **`app` dentro do Compose de teste (`--scale app=3`)** — mais próximo de produção, mas fault injection por instância, kill no ponto exato e restart controlado ficam frágeis; mantido apenas no `docker-compose.yml` de dev para demonstração manual.
- **PGlite/PostgreSQL embutido e ElasticMQ** — mais leves, mas não garantem a mesma semântica de `FOR UPDATE`, `SKIP LOCKED`, `lock_timeout` e redrive que o enunciado avalia; ElasticMQ não é LocalStack/MiniStack.
- **Mocks de PostgreSQL/SQS** — eliminatório (§14); restritos a `test/unit/`.

## Consequences
- `bun run test:unit` continua sem infraestrutura; integração, concorrência e carga exigem o Compose de teste de pé.
- Dev e teste podem rodar ao mesmo tempo na mesma máquina.
- O mesmo binário/entrypoint da aplicação é exercitado nos testes, só que fora de container; diferenças de imagem (Dockerfile) não são cobertas pela suíte e ficam para o smoke de G7.
- Execuções acumulam linhas no banco até um `down -v`; aceitável porque as asserções são escopadas.

## Risk

**R1. Healthcheck verde antes da infraestrutura estar utilizável.** `/_localstack/health` responde `running` antes dos scripts de `ready.d` criarem as filas; `pg_isready` fica verde durante o restart interno do entrypoint do Postgres na primeira inicialização; o Keycloak responde na `8080` antes do import do realm. `up --wait` retorna e o primeiro teste recebe `QueueDoesNotExist`, conexão recusada ou 401 — falha intermitente só na primeira execução após `down -v`.

*Nível*: moderado

*Suggest*: LocalStack com healthcheck em `/_localstack/init/ready` checando `completed: true` para o estágio `READY`; Postgres com `pg_isready -h 127.0.0.1` (força TCP, que só abre após o restart do entrypoint) e `start_period`; Keycloak em `9000/health/ready` conforme ADR-006 R1. Além disso, o preload faz um *probe* real de cada dependência (`SELECT 1`, `GetQueueUrl` da fila base, `GET /realms/wagering/.well-known/openid-configuration`) com `pollUntil` e timeout explícito antes do primeiro teste.

**R2. Testes apontando para o ambiente de dev.** Se `DATABASE_URL`/`SQS_ENDPOINT` vierem do `.env` de dev (ou do shell do desenvolvedor) em vez do `.env.test`, `migration:down` do teste de schema derruba o banco de dev e as filas de teste recebem mensagens reais.

*Nível*: grave

*Suggest*: o preload carrega **só** `.env.test` (sobrescrevendo o ambiente) e aborta se `DATABASE_URL` não contiver o banco `wagering_test` na porta `55432` ou se `SQS_ENDPOINT` não for a porta `14566`. O script `test:schema` faz a mesma checagem antes de qualquer `down`. Nomes distintos de banco (`wagering_test`) e de projeto Compose tornam o erro visível em vez de silencioso.

**R3. Estado acumulado quebrando asserções globais.** Como o banco não é resetado entre execuções, asserções como "outbox vazia" (C8), contagem de `inbox_messages` ou "nenhuma linha `PENDING_REFERENCE`" falham por sobras de execuções anteriores ou de outro arquivo da mesma execução (o `OutboxPublisher` de um teste também drena eventos de outro).

*Nível*: moderado

*Suggest*: helpers de asserção recebem o conjunto de `walletId`s do teste e filtram por ele (`assertLedgerConsistent(walletId)`, `assertOutboxDrained(walletIds)`); proibir `SELECT count(*)` sem filtro em teste (regra no review/lint). Para C6, contar publicações por `eventId` dos eventos criados pelo próprio teste, consumindo da fila `wagering-events-<runId>.fifo`.

**R4. Testes de falha lentos e não determinísticos por causa dos tempos do SQS.** C5 depende do `VisibilityTimeout` (30 s em produção) para a mensagem reaparecer; o backoff de retry e o `maxReceiveCount` da DLQ multiplicam isso. Com `sleep` fixo o teste fica lento e intermitente em máquina carregada.

*Nível*: moderado

*Suggest*: filas por execução com `VisibilityTimeout` de 2–3 s e backoff do consumer configurável por env (`SQS_RETRY_BASE_DELAY_MS`), como já é feito com `PENDING_BASE_DELAY_MS`. Toda espera via `pollUntil(cond, timeoutMs)` com timeout explícito por teste; nada de `sleep`. Registrar no relatório de carga que os tempos de teste diferem dos de produção.

**R5. Durabilidade relaxada mascarando comportamento real.** `tmpfs` (e, se adotado, `fsync=off`/`synchronous_commit=off`) acelera a suíte, mas um teste futuro que reinicie o **Postgres** (e não só a app) perde todos os dados e falha de forma confusa; também não exercita latência real de commit no teste de carga.

*Nível*: baixo

*Suggest*: manter `tmpfs` só para integração/concorrência e documentar que C8 reinicia apenas a aplicação. Para `test:load`, usar volume em disco e `fsync` padrão (override `docker-compose.load.yml` ou variável), e registrar a configuração no `REPORT.md`.

**R6. Imagens com tag flutuante mudam o comportamento sem aviso.** `localstack/localstack:latest` e `keycloak:latest` trocam de versão entre execuções; mudanças de porta de health, de semântica FIFO ou de exigência de licença/token na imagem do LocalStack quebram a suíte do avaliador num `docker compose up` limpo.

*Nível*: moderado

*Suggest*: fixar versões exatas (patch) das três imagens nos dois Compose e documentá-las no README do projeto; se a versão do LocalStack escolhida exigir token, trocar para MiniStack (aceito no §4) sem mudar o código, já que a app só conhece `SQS_ENDPOINT`. Smoke do G7 roda a partir de `docker compose pull` limpo.

**R7. Consumo de recursos da máquina do avaliador.** Keycloak (~500 MB), LocalStack, Postgres, mais 3 instâncias da app e o gerador de carga no host disputam CPU/RAM; timeouts de lock (`lock_timeout = 2s`) e de testes passam a estourar por falta de recurso, não por bug.

*Nível*: baixo

*Suggest*: Keycloak no profile `auth` (fora até o G5 e opcional para quem não roda os testes de auth), `mem_limit` explícito por serviço e requisitos mínimos no README. `pollUntil` com timeouts generosos em integração e estritos só onde o tempo é a asserção.

**R8. Fault injection disponível fora de teste.** `FAULT_INJECT` derruba o processo com `exit(137)`; se a variável for lida em qualquer ambiente, uma configuração copiada do `.env.test` vira indisponibilidade em produção.

*Nível*: baixo

*Suggest*: a app só honra `FAULT_INJECT` quando `NODE_ENV=test` e loga em `warn` no boot quando ela está ativa; o schema zod do `ConfigModule` rejeita a variável com `NODE_ENV=production`.

## Revisit conditions
- Necessidade de testar a imagem Docker da app (Dockerfile, sinais, limites de memória) na própria suíte → adicionar serviço `app` ao Compose de teste para um subconjunto (smoke/C8).
- Suíte de integração passar de ~5 min → paralelizar por arquivo com bancos por worker (`wagering_test_<n>`).
- LocalStack deixar de ser utilizável sem token → MiniStack.

## Evidence
- `docker compose -f docker-compose.test.yml down -v && docker compose -f docker-compose.test.yml up -d --wait && bun test` verde do zero (critério do G7).
- Preload abortando com mensagem clara quando o Compose de teste está fora ou quando `DATABASE_URL` aponta para o banco de dev.
- Duas execuções seguidas de `bun test` sem `down -v` verdes (prova do isolamento por dados).
- C4, C5 e C8 verdes usando `Bun.spawn` contra o Compose de teste.

## Confidence
Média — o desenho segue o que `design/04-testing.md` já assume, mas os healthchecks do LocalStack e do Keycloak e os tempos de visibilidade dos testes de falha só se confirmam quando o G1 e o G4 forem implementados.
