# MEMORY.md — memória compartilhada entre agentes

> Contexto de trabalho para qualquer modelo (Claude, Gemini, 6.2 Sol, Codex…).
> **Não é fonte de decisão**: regras em `AGENTS.md`, decisões em `docs/adrs/`, escopo em `docs/gates/handoff.md`, passos em `docs/gates/roadmap.md`.
> Protocolo de atualização: seção "Memória compartilhada" do [`AGENTS.md`](AGENTS.md).

## Estado atual
<!-- Reescreva esta seção inteira ao fim de cada sessão. Máx. ~30 linhas. -->

- **Atualizado em:** 2026-11-28 13:15 BRT · por: Claude
- **Branch:** `g4-messaging` (pushed em `origin/g4-messaging`; PR para a `main` aberto, aguardando revisão)
- **Gate:** G0–G3 fechados (G3 na `main`, PR #3). **G4 implementado** (plano `docs/plans/2026-11-28-plano-g4.md`, D1–D12 aprovados; roadmap G4.1–G4.8 `[x]`); aguarda revisão do arquiteto e merge
- **Último commit verde:** `docs(g4): evidência do gate` (ver `git log -1`). Do zero: test:schema ok; unit 341, integration 75, concurrency 9 (C1–C8) pass; typecheck, typecheck:tests e purity ok. Evidência: `docs/reviews/2026-11-28-evidencia-g4.md`
- **Imagens:** postgres:16.16-alpine · localstack/localstack:4.14.0 (sem token) · quay.io/keycloak/keycloak:26.6.2 · oven/bun:1.4.5-slim
- **Libs:** NestJS 12.6.3 · MikroORM 6.6.20 · @aws-sdk/client-sqs 3.1179.0 · zod 4.6.7 · TypeScript 7.0.2 · Bun 1.4.5
- **Como rodar:** testes → `docker compose -f docker-compose.test.yml up -d --wait` + `bun run migration:up` + `bun run test:schema`; dev → `docker compose up -d --wait --scale app=3` (nesta máquina `env APP_PORTS=3100-3102 …`, porta 3000 ocupada)
- **Próximo passo:** revisão/merge do G4; depois handoff do G5 (auth) ou G6 (métricas: ligar os ganchos do D1 ao `prom-client`)
- **Pendências do plano de correção:** F3.6 (README do projeto) no G7
- **Bloqueios:** nenhum. O Bun não está na VM do dispositivo e o proxy dela bloqueia o GitHub: os testes rodam na nuvem e o push sai de lá

## Aprendizados e armadilhas
- `em.execute` (SQL cru do MikroORM) devolve `timestamptz` como **string**, não `Date`: converta com `new Date(...)` (o publisher quebrou com `occurredAt.getTime is not a function`).
- Abertura de wallet gera `WagerTransactionProcessed` com `aggregateId` = id da tx OPENING (não a wallet) + `WalletBalanceChanged` com a wallet.
- Teste de reentrega pela fila: o FIFO descarta o mesmo `MessageDeduplicationId` por 5 min; reenvie com `dedupId` diferente (`sendWagerMessage(..., { dedupId })`) para simular a reentrega tardia do mesmo `messageId`.
- `bun run test:integration` não passa `--timeout`: testes de mensageria que esperam visibilidade/redrive declaram o timeout no próprio `test(...)`.
- Pool de 10 com `acquireTimeoutMillis` 1500: 200 requests simultâneos podem dar 503 TRANSIENT por espera de conexão; testes de concorrência reenviam com a mesma key (contrato ADR-010).
<!-- Fatos descobertos na implementação que não estão nos docs. Uma linha cada; remova se virar ADR/spec. -->

- `CLAUDE.md` e `GEMINI.md` só importam `AGENTS.md`; não coloque regras neles.
- O usuário usa **fish**: nada de `export`/`source .env`; env via `bun --env-file=` nos scripts.
- `docs/reviews/2026-11-28-revisao-documentacao.md` chama a ADR-008 de "Proposed"; hoje está Accepted (revisão é histórica, não editar).
- Seções *Risk/Suggest* não commitadas nas ADRs 001–007 são sugestões, não decisão (ex.: ADR-001 R4 replay antes do lock contraria `design/01`).
- LocalStack `4.14.0` (build 2026-02-26) sobe sem token de conta; tags mais novas não testadas. Healthcheck em `/_localstack/init/ready` (`"completed": true`).
- Imagem do Keycloak não tem `curl`: healthcheck via `/dev/tcp` do bash na porta 9000.
- **Não use `pkill -f main.ts`**: casa com processos de outros containers da máquina (derrubou `agentes-agentes-1`, que reiniciou sozinho). Pare a app pelo PID.
- PG/SQS recusando conexão viram `AggregateError` (IPv4+IPv6) no Bun; o health mostra o `code` do 1º erro.
- Nesta máquina a porta 3000 do host está ocupada (`agentes-agentes-1` em 127.0.0.1:3000): o compose de dev aceita `env APP_PORTS=3100-3102 docker compose up …` (padrão `3000-3002`).
- `design/01` passos 5–6: ledger precisa ser inserido **depois** da tx (FK imediata) — R06.
- Wallet aberta com saldo 0 começa em `version 1` sem lançamento; 1º lançamento é v2 — R15.
- Nunca marque passos do roadmap com substituição global (`5. [ ]` → `5. [x]` marcou G3.5/G4.5/G7.5 sem implementação no `1a02a8b`); edite a linha exata.
- `tsconfig.json` não inclui `test/`: use `bun run typecheck:tests` (`tsconfig.test.json`) para checar os testes.
- O preload dos testes de integração vai por `--preload` nos scripts, não pelo `bunfig.toml`: um preload global exigiria infraestrutura também no `test:unit` (o `process.argv` do preload não diz quais arquivos rodam).
- `bun --env-file` **não** sobrescreve variáveis já definidas no shell (`env NODE_ENV=development bun --env-file=.env.test …` imprime `development`; conferido no Bun 1.4.4). Por isso a guarda do `down` não depende de `NODE_ENV`.
- O container da nuvem do Claude Code tem `dockerd`: `dockerd &` + `docker compose -f docker-compose.test.yml up -d --wait` roda a suíte de integração lá quando a VM do dispositivo não tem Bun.
- O MikroORM grava `MIKRO_ORM_COLORS` em `process.env` ao iniciar. Num processo de teste que iniciou o ORM, um `Bun.spawn` da app herda a variável e o boot (que recusa `MIKRO_ORM_*`) aborta: o `startApp` filtra `MIKRO_ORM_*` do env herdado.

## Log
<!-- Só acrescente no FIM. Nunca edite ou apague entradas antigas. Formato fixo abaixo.
### AAAA-MM-DD HH:MM BRT · <modelo> · <gate/passo>
- Feito: …
- Evidência: `<comando>` → <resultado resumido>
- Commit: <hash ou "não commitado">
- Pendências: …
-->

> Entradas de G0 e G1 (05:40–07:03 BRT): [`docs/memory/log-2026-11-28.md`](docs/memory/log-2026-11-28.md).

### 2026-11-28 08:40 BRT · Claude · correção do roadmap (revisão G1 S2/P3)
- Feito: G3.5, G4.5 e G7.5 voltaram para `[ ]` em `docs/gates/roadmap.md` (linhas 83, 96, 119). Tinham sido marcados por engano no `1a02a8b` por uma substituição global; nada deles foi implementado. Entradas antigas do Log não foram editadas.
- Evidência: `grep -n '\[x\]' docs/gates/roadmap.md` → só G0, G1 e G2.
- Commit: `docs(roadmap): desmarca G3.5, G4.5 e G7.5 marcados por engano`
- Pendências: levar para a `main` (PR) e para a `g3-persistence` (merge); demais achados em `/mnt/project-files/revisao-g1/2026-11-28-analise-revisao-g1.md`.

### 2026-11-28 08:50 BRT · Claude · G2 (fortalecimento dos testes unitários, aprovado pelo arquiteto)
- Feito: análise de `docs/reviews/2026-11-28-cobertura-unitaria-g2.md` em `docs/reviews/2026-11-28-analise-cobertura-g2.md`; ~57 casos novos/fortalecidos em `test/unit/` (contexto da referência, matriz de kinds, PENDING, resultBalance, retry ADR-009, golden SHA-256, eventos, inbox/outbox, ledger, Money.fromStored). `src/` intocado. Scripts de mutação em `docs/reviews/2026-11-28-mutacoes/`.
- Evidência: `bun run test:unit` → 210 pass, 0 fail; `tsc` estrito incluindo testes → OK; `bun run check:domain-purity` → OK; `muts.py` + `mut.py` → 66 de 69 mortas (sobrevivem W4, W5, L2, equivalentes).
- Commit: ver `git log -1` (local, sem push)
- Pendências: handoff do G3; opcional trocar `throw new Error` por `InvalidTransactionStateError` em `settleWager` (exige aprovação, `domain/` congelado).

### 2026-11-28 10:25 BRT · Claude · G3 (plano e handoff)
- Feito: plano `docs/plans/2026-11-28-plano-g3.md` (10 passos, D1–D8) aprovado pelo arquiteto; `docs/gates/handoff.md` reescrito **com autorização escrita do arquiteto** ("concordo e edite o handoff"), autorizando o G3 com as exceções D2 (arquivos novos em `test/unit/`) e D7 (troca de `Error` em `wager-settlement.ts` e `wagering-events.ts`).
- Evidência: só documentação.
- Commit: `docs(g3): plano aprovado e handoff do G3`
- Pendências: G3 passo 0.

### 2026-11-28 10:40 BRT · Claude · G3 passo 0 (preparação: revisão do G1 P5/B1/S5)
- Feito: guarda única `scripts/lib/test-env-guard.ts` (URL completa do banco de testes, endpoint SQS 14566, recusa de `MIKRO_ORM_*`, `current_database()`); `migrate.ts` usa a guarda no `down` qualquer que seja o `NODE_ENV` e confere o banco efetivo antes do `migrator.down`; `test-schema.ts` usa a guarda; timeout do `/health/ready` 1500 → 1000 ms. Testes novos: `test/unit/test-env-guard.test.ts` (T1), `test/unit/migrate-guard.test.ts` (T2), `test/integration/migrate-effective-db.test.ts` (T3).
- Evidência: `bun run test:unit` → 233 pass; `bun test test/integration` → 2 pass; com o `migrate.ts` antigo, 2 dos 3 testes do T2 falham; `migration:down` → `up` → `test:schema` verde; `test:schema` com `…/wagering_test_prod` → recusa, exit 1; `typecheck`, `tsc` incluindo testes e `check:domain-purity` OK. Rodado no container da nuvem com o compose de testes.
- Commit: `fix(g3): guarda única do banco de testes e timeout do health`
- Pendências: passo 1 (migration 0002). Passo 0 não tem linha própria no roadmap.

### 2026-11-28 10:30 BRT · Claude · G3 passo 1 / roadmap G3.0 (migration 0002)
- Feito: `migrations/sql/0002_result_balance_currency_and_reversal_resolved.{up,down}.sql` exatamente como em `spec/02` + `Migration0002ResultBalanceCurrency`; `schema-check.sql` com 2 casos novos (reversão PROCESSED sem referência resolvida; saldo sem moeda) e as linhas existentes com `result_balance_amount` ganhando `result_balance_currency`.
- Evidência: `migration:up` → `test:schema` (24 checagens ok, ALL PASSED) → `migration:down` até zero → `migration:up` → `test:schema` verde.
- Commit: `feat(g3): migration 0002`
- Pendências: nenhuma

### 2026-11-28 10:32 BRT · Claude · G3 passo 2 / roadmap G3.7 (preload, assertLedgerConsistent, health)
- Feito: preload `test/support/setup.ts` (aplica o `.env.test` por cima do env, guardas, checa PG e LocalStack com dica do compose, `migration:up`, filas da execução com DLQ e apaga no fim) passado por `--preload` nos scripts; `assertLedgerConsistent`, `startApp` (Bun.spawn + porta livre + espera do ready), `pollUntil`, `testDb` (Bun.sql); testes do helper (com OPENING, aberta em 0 com v2, vazia e 4 divergências forjadas), contrato do health (T7) e timeout de 1 s com PG pausado (T5); `typecheck:tests`.
- Evidência: `bun run test:integration` → 12 pass (4 arquivos); `test:unit` → 233 pass; `typecheck:tests` OK.
- Commit: `test(g3): preload e assertLedgerConsistent`
- Pendências: nenhuma

### 2026-11-28 10:34 BRT · Claude · G3 passo 3 / roadmap G3.1 (EntitySchemas e mappers)
- Feito: tipos de linha + `EntitySchema` (wallets, ledger, wager_transactions, outbox, inbox) em `*/infrastructure/*.rows.ts`; mappers `toDomain` (`rehydrate` + `Money.fromStored`) e `toRow` (`toJSON().amount`), `result_balance_*` em par, `PENDING` recusado; `ENTITY_SCHEMAS` no `createOrmConfig` com `allowGlobalContext: false` explícito.
- Evidência: `test:unit` → 242 pass (mappers sem banco); `test:integration` → 14 pass (ida e volta de `9999999999999999.99` pelo PG real + `assertLedgerConsistent`); `typecheck:tests` e `check:domain-purity` OK.
- Commit: `feat(g3): entity schemas e mappers`
- Pendências: nenhuma

### 2026-11-28 10:40 BRT · Claude · G3 passo 4 / roadmap G3.2 (repositórios e lock)
- Feito: portas em `src/application/ports.ts` (repositórios + `TransactionRunner`) e erros de aplicação; repositórios MikroORM recebendo o `em` do callback; `lockById` com `PESSIMISTIC_WRITE` + `refresh`; `updateBalance` com `WHERE version` e `affectedRows === 1`; `MikroOrmTransactionRunner` (fork novo, `SET LOCAL lock_timeout 2s / statement_timeout 5s`, `fail_before_commit`, normalização de erros do driver); `classifyPersistenceError` (tabela de design/01); boot recusa `MIKRO_ORM_*`.
- Evidência: `test:unit` → 260 pass (inclui tradutor de erros e config do ORM); `test:integration` → 17 pass: versão desatualizada → InvariantViolation com rollback, wallet A presa noutra conexão → `LockTimeoutError` em ~2 s enquanto B conclui em < 1 s, app com `MIKRO_ORM_ALLOW_GLOBAL_CONTEXT=true` não sobe (T4).
- Commit: `feat(g3): repositórios com lock pessimista`
- Pendências: nenhuma

### 2026-11-28 10:43 BRT · Claude · G3 passo 5 (G3.3)
- Feito: CreateWalletUseCase (OPENING PROCESSED + ledger v1 + 2 eventos na outbox; saldo 0 só a wallet; 23505 uq_wallet_player_currency → WALLET_ALREADY_EXISTS), WalletQueries (wallet, ledger DESC com cursor base64url {"v"}, limit+1), TransactionQueries (id e provider+external), UuidV7Generator e SystemClock em src/infrastructure/system.ts
- Evidência: test:unit 286 pass; test:integration 22 pass (8 arquivos); typecheck:tests OK; check:domain-purity OK
- Commit: feat(g3): criação de wallet e consultas
- Pendências: nenhuma

### 2026-11-28 10:48 BRT · Claude · G3 passo 6 (G3.4 + G3.5)
- Feito: ProcessWagerTransactionUseCase (lock → WALLET_NOT_FOUND → classifyIdempotency → referência/alreadyReversed → settleWager → tx → ledger → updateBalance → outbox na mesma transação; retry único em fork novo para uq_tx_provider_key/external e uq_tx_single_reversal; INVARIANT grava FAILED em transação nova), classifyIdempotency e toHttpResult puros, D7 (InvalidTransactionStateError em wager-settlement.ts e wagering-events.ts)
- Evidência: test:unit 298 pass; test:integration 34 pass (9 arquivos); typecheck e typecheck:tests OK; check:domain-purity OK
- Commit: feat(g3): processamento de apostas
- Pendências: nenhuma

### 2026-11-28 10:52 BRT · Claude · G3 passo 7 (G3.6)
- Feito: Controllers de spec/03 (POST/GET /wallets, ledger, POST /wagering/transactions, GETs de transação), validação zod strict antes do use case (INVALID_MONEY, KIND_NOT_ALLOWED para OPENING, IDEMPOTENCY_KEY_REQUIRED), filtro global com envelope e Retry-After: 1 no 503, X-Correlation-Id propagado/gerado, módulos Nest com useFactory; sem auth (G5)
- Evidência: typecheck OK; test:unit 298 pass; test:integration 44 pass (inclui api.test.ts do passo 8); check:domain-purity OK
- Commit: feat(g3): api http
- Pendências: pergunta ao arquiteto: a taxonomia da ADR-010 não tem código para 404 (usamos NOT_FOUND, já previsto em errors.ts)

### 2026-11-28 10:52 BRT · Claude · G3 passo 8 (G3.8)
- Feito: test/integration/api.test.ts com a app real (Bun.spawn): fail_before_commit sem nada persistido, 409 (key com payload diferente e externalId com outra key), 422 nova e replay, WALLET_NOT_FOUND 422 sem transactionId, 400 (campo extra, 25.5, number, sem header, header vazio, header > 200, OPENING, REFUND sem referência, JSON inválido), 503 LOCK_TIMEOUT com Retry-After, 500 FAILED por trigger de teste e replay 500, 202 PENDING_REFERENCE
- Evidência: test:integration 44 pass (10 arquivos); typecheck:tests OK
- Commit: test(g3): integração da api
- Pendências: nenhuma

### 2026-11-28 10:59 BRT · Claude · G3 passo 9 (G3.9) — gate G3 concluído
- Feito: C1, C2 e C3 (a e b, sincronização explícita) em test/concurrency, cliente reenvia 503 com a mesma key; evidência do gate em docs/reviews/2026-11-28-evidencia-g3.md; critério de saída do plano marcado
- Evidência: do zero (compose down -v/up): migration:up 0001+0002; test:schema ALL PASSED; test:unit 298 pass; test:integration 44 pass; test:concurrency 4 pass; typecheck e typecheck:tests OK; check:domain-purity OK; mutações 66/69 mortas, sobrevivem só W4, W5, L2 (equivalentes)
- Commit: test(g3): concorrência C1–C3 + docs(g3): evidência do gate
- Pendências: 4 perguntas ao arquiteto na evidência (pool × rajada, código do 404, corpo do 500, ADR-004 R5)

### 2026-11-28 11:35 BRT · Claude · G4 (plano)
- Feito: plano `docs/plans/2026-11-28-plano-g4.md` (passo 0 de preparação + G4.1–G4.8; decisões D1–D12 para o arquiteto: métricas como ganchos até o G6, erro desconhecido = transitório, env de tempo só em teste, schema strict da mensagem, ordem entre pendentes irmãs, prontidão sem HTTP, prova de publicação por log por causa da dedup de 5 min do FIFO, massa do C6, transitório por lock segurado, filas por arquivo de teste, crash por SIGKILL, laço do consumer por lote). Conferido contra o README §7.1, §10, §11, §13: nenhuma ADR do G4 contraria o enunciado.
- Evidência: só documentação.
- Commit: não commitado (aguarda aprovação)
- Pendências: aprovação do plano; roadmap G4 continua `[ ]`.

### 2026-11-28 12:20 BRT · Claude · G4 passos 0–2 (G4.1 + G4.2)
- Feito: aprovação D1–D12 registrada no handoff e no plano (commit `docs(g4): plano aprovado e handoff do G4`). Env de tempo só em teste (D3) com `superRefine`; flags de papel honradas (`HTTP_ENABLED=false` → `app.init()` + linha `ready` no stdout); clientes SQS do consumer (timeout > long poll) e do publisher (`maxAttempts 1`, 5 s); `WorkersHost` para os workers no `beforeApplicationShutdown`. Inbox no use case depois do lock (hash de envelope em `messaging/application/envelope-hash.ts`); schema strict da mensagem reaproveitando os campos do HTTP (`wagering/application/wager-request.schema.ts`); `classifyConsumerOutcome` puro; `SqsWagerConsumer` (lote por vez, grupos em paralelo, DLQ explícita só apaga depois do SendMessage, retry por visibilidade). O código do publisher e do worker de pendências entrou junto (o `MessagingModule` liga os três), mas só é testado nos passos 4 e 5.
- Evidência: `bun run test:unit` → 335 pass; `test/integration/consumer-inbox.test.ts` 4 pass, `boot-flags.test.ts` 3 pass, `consumer-errors.test.ts` 8 pass (inclui transitório → 5 recebimentos → DLQ do redrive, e falha no envio à DLQ → não apaga); suíte do G3 44 pass sem mudança; `typecheck`, `typecheck:tests`, `check:domain-purity` OK.
- Commit: `feat(g4): consumer sqs com inbox, classificação de erro e dlq`
- Pendências: passos 3–8.

### 2026-11-28 12:25 BRT · Claude · G4 passo 3 (G4.3)
- Feito: teste do shutdown (o código veio no commit anterior): `SIGTERM` com mensagem parada no lock da wallet conclui dentro da carência; com `SHUTDOWN_GRACE_MS=300` a mensagem volta visível em < 2 s e outra instância aplica uma vez.
- Evidência: `test/integration/shutdown.test.ts` → 2 pass.
- Commit: `test(g4): shutdown gracioso`
- Pendências: passos 4–8.

### 2026-11-28 12:45 BRT · Claude · G4 passos 4–5 (G4.4 + G4.5)
- Feito: correção do publisher (timestamps do `em.execute` chegam como string); testes do `OutboxPublisher` (unit com fake store/SQS: sucesso parcial, exceção ambígua, lote de 10, backoff até 5 min; integração: envelope v1 de spec/04 na fila, `MessageGroupId`/dedup/atributo, `published_at` só do confirmado, fila de eventos apagada → `attempts` e `last_error`) e do `PendingReferenceWorker` (REFUND antes da BET aplicado e replay 200; reagendamento sem evento novo; TTL curto → `REFERENCE_NOT_FOUND` + `Rejected`; lease vencido → `LEASE_LOST` e um único processamento; irmãs: a mais antiga vence mesmo com a nova pega primeiro).
- Evidência: `test/unit/outbox-publisher.test.ts` 6 pass; `outbox-publisher.test.ts` 2 pass; `pending-worker.test.ts` 3 pass; `pending-lease.test.ts` 2 pass.
- Commit: `feat(g4): outbox publisher e worker de pendências`
- Pendências: passos 6–8.

### 2026-11-28 12:50 BRT · Claude · G4 passo 6 (G4.6)
- Feito: teste de `crash_after_publish_before_mark` (o código entrou nos commits anteriores: `SIGKILL` em si mesmo no publisher e no consumer, só com `NODE_ENV=test`). Helper `test/support/outbox.ts` isola a outbox do teste (empurra pendências de outros arquivos para o futuro e devolve depois).
- Evidência: `test/integration/fault-injection.test.ts` → 1 pass (processo morre com SIGKILL, 3 linhas continuam pendentes, outra instância republica os mesmos 3 `eventId`, dedup por `eventId` aplica 3).
- Commit: `test(g4): fault injection de crash`
- Pendências: passos 7–8 (o `crash_after_commit_before_ack` é provado no C5).

### 2026-11-28 13:00 BRT · Claude · G4 passo 7 (G4.7)
- Feito: `test/integration/messaging-flows.test.ts`: redelivery concorrente em 2 instâncias (1 aplicada + 1 replay), retry → sucesso no 3º recebimento, 2 publishers sem `eventId` em comum, restart com fila e outbox pendentes, reversão paralela REFUND (HTTP) ∥ ROLLBACK (fila) com e sem a BET já gravada (INV-F09: 1 PROCESSED + 1 ALREADY_REVERSED, 1 crédito).
- Evidência: `bun run test:integration` → 75 pass, 0 fail (19 arquivos, 136 s).
- Commit: `test(g4): integração de mensageria`
- Pendências: passo 8 (C4–C8 e evidência).

### 2026-11-28 13:15 BRT · Claude · G4 passo 8 (G4.8) — gate G4 concluído
- Feito: C4 (3 instâncias, HTTP round-robin + fila na mesma wallet), C5 (crash depois do commit e antes do ack → replay pela inbox), C6 (2 publishers, 220 eventos de 100 BETs reais, interseção vazia), C7 (REFUND pela fila antes da BET), C8 (SIGKILL nas 3 instâncias com fila e outbox pendentes → 3 novas drenam tudo). Evidência em `docs/reviews/2026-11-28-evidencia-g4.md`; critério de saída do plano marcado.
- Evidência: do zero (compose down -v/up): migration:up 0001+0002; test:schema ALL PASSED; test:unit 341 pass; test:integration 75 pass; test:concurrency 9 pass; typecheck, typecheck:tests e check:domain-purity OK; `domain/`, `shared/` e testes do G2 intocados.
- Commit: `test(g4): concorrência C4–C8` + `docs(g4): evidência do gate`
- Pendências: revisão do arquiteto e merge na `main` por PR com merge commit.

