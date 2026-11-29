# MEMORY.md — memória compartilhada entre agentes

> Contexto de trabalho para qualquer modelo (Claude, Gemini, 6.2 Sol, Codex…).
> **Não é fonte de decisão**: regras em `AGENTS.md`, decisões em `docs/adrs/`, escopo em `docs/gates/handoff.md`, passos em `docs/gates/roadmap.md`.
> Protocolo de atualização: seção "Memória compartilhada" do [`AGENTS.md`](AGENTS.md).

## Estado atual
<!-- Reescreva esta seção inteira ao fim de cada sessão. Máx. ~30 linhas. -->

- **Atualizado em:** 2026-11-28 21:10 BRT · por: Claude
- **Branch:** `g8-hardening` (de `main` em `c620567`), só local; push/PR quando o arquiteto pedir. Merge na `main` por PR com merge commit
- **Gate:** G0–G7 na `main` (G6 `2b6c947`, G7 `c620567`). **G8 implementado** (plano `docs/plans/2026-11-28-plano-g8.md`, D1–D14 na recomendação por pedido do arquiteto: "Crie um plano … e depois implemente"); roadmap G8.1–G8.7 `[x]`
- **Decisões de negócio do arquiteto (23:24/23:27 BRT de 28/11 no relógio do projeto):** ADR-014 (um resultado por BET) e ADR-006 § Dono da wallet (1º provider que operar)
- **Último commit verde:** `docs(g8): evidência do gate`. Do zero: test:schema ok (0001–0003); `bun run test` 626 pass; typecheck, typecheck:tests, purity ok. Evidência: `docs/reviews/2026-11-28-evidencia-g8.md`
- **Imagens/libs:** sem mudança desde o G7 (postgres 16.16, localstack 4.14.0, keycloak 26.6.2, bun 1.4.5, MikroORM 6.6.20, pg 8.20)
- **Como rodar:** testes → compose de testes `up -d --wait` + `bun run migration:up` + `bun run test`; dev → `docker compose up -d --wait --scale app=3` + `bun run smoke`
- **Credenciais de dev:** clients `provider-a`, `provider-b`, `operator-cli`, secret `<client>-dev-secret`
- **Próximo passo:** revisão do G8 pelo arquiteto; ok para atualizar o `handoff.md` (texto no §5 do plano); ADR-012/013 aceitas (passos 1 e 2 da ADR-012 feitos; passo 3 pela Revisit condition)
- **Bloqueios:** nenhum

## Aprendizados e armadilhas
- Keycloak (import de realm): o papel de um client `client_credentials` vai no usuário `service-account-<clientId>` (`serviceAccountClientId` + `realmRoles`), não no client; sem ele o token sai sem `realm_access.roles`.
- `jose`: erro de rede ao buscar o JWKS não é `JOSEError`; o verificador trata como 401 só a lista explícita de erros de token e o resto como 503.
- `em.execute` (SQL cru do MikroORM) devolve `timestamptz` como **string**, não `Date`: converta com `new Date(...)` (o publisher quebrou com `occurredAt.getTime is not a function`).
- Abertura de wallet gera `WagerTransactionProcessed` com `aggregateId` = id da tx OPENING (não a wallet) + `WalletBalanceChanged` com a wallet.
- Teste de reentrega pela fila: o FIFO descarta o mesmo `MessageDeduplicationId` por 5 min; reenvie com `dedupId` diferente (`sendWagerMessage(..., { dedupId })`) para simular a reentrega tardia do mesmo `messageId`.
- `bun run test:integration` não passa `--timeout`: testes de mensageria que esperam visibilidade/redrive declaram o timeout no próprio `test(...)`.
- Pool de 10 com `acquireTimeoutMillis` 1500: 200 requests simultâneos podem dar 503 TRANSIENT por espera de conexão; testes de concorrência reenviam com a mesma key (contrato ADR-010).
- Container da nuvem do Claude Code exporta `BUN_OPTIONS=--smol` no shell: rode carga/medições com `env -u BUN_OPTIONS …` (os processos do `Bun.spawn` herdam).
- Na nuvem, `docker build` da app falha com `SELF_SIGNED_CERT_IN_CHAIN` (proxy): construir `wagering-app:dev` com Dockerfile temporário que copia `/root/.ccr/ca-bundle.crt` (`--build-context ca=/root/.ccr`, `NODE_EXTRA_CA_CERTS`) e subir com `--no-build`. Docker Hub pode dar 429: repetir o `docker pull`.
- Publisher da outbox espera 200 ms entre ciclos mesmo com lote cheio (`busyDelayMs`): teto ≈ 40 eventos/s por instância (REPORT de carga).
- `bun run test` (preload + `--timeout 60000`) roda unit + integração + concorrência num processo só sem interferência (G7).
- `pg` 8.x: `query_timeout` rejeita a query mas **não fecha** a conexão; o knex a devolve ao pool presa. Por isso `pg-connection-guard.ts` destrói o socket no `Query read timeout`.
- Proxy TCP de teste (`test/support/fault-proxy.ts`): em `pause()` o FIN/RST de um lado não pode passar para o outro, senão a "partição" vira queda limpa e o teste passa sem o `query_timeout`.
- `knex` loga `Connection Error: <SQL com valores> - <errno>` via `console.warn`; `driverOptions.log` do MikroORM troca esse logger.
<!-- Fatos descobertos na implementação que não estão nos docs. Uma linha cada; remova se virar ADR/spec. -->

- `CLAUDE.md` e `GEMINI.md` só importam `AGENTS.md`; não coloque regras neles.
- O usuário usa **fish**: nada de `export`/`source .env`; env via `bun --env-file=` nos scripts.
- `docs/reviews/2026-11-28-revisao-documentacao.md` chama a ADR-008 de "Proposed"; hoje está Accepted (revisão é histórica, não editar).
- Seções *Risk/Suggest* não commitadas nas ADRs 001–007 são sugestões, não decisão (ex.: ADR-001 R4 replay antes do lock contraria `design/01`).
- LocalStack `4.14.0` (build 2026-02-26) sobe sem token de conta; tags mais novas não testadas. Healthcheck em `/_localstack/init/ready` (`"completed": true`).
- Imagem do Keycloak não tem `curl`: healthcheck via `/dev/tcp` do bash na porta 9000.
- **Não use `pkill -f main.ts`**: casa com processos de outros containers da máquina (derrubou `agentes-agentes-1`, que reiniciou sozinho). Pare a app pelo PID.
- A outbox é uma só no banco de teste: num arquivo com duas apps, só uma pode ter `OUTBOX_ENABLED`, senão o publisher da outra publica os eventos do teste na própria fila (o teste de "fila apagada" nunca falha).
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

> Entradas de G0 a G4 (05:40–13:15 BRT): [`docs/memory/log-2026-11-28.md`](docs/memory/log-2026-11-28.md).

### 2026-11-28 14:45 BRT · Claude · G5 planejamento
- Feito: conferido que o PR #4 (G4) está na `main` (merge `674d3bd`); branch `g5-auth` criada a partir dela; plano `docs/plans/2026-11-28-plano-g5.md` (passo 0 + G5.1–G5.3 em 6 commits, arquivos, testes, evidência, decisões D1–D12). ADR-006 conferida contra o README §2: sem contradição. Achados: `realm.json` hoje só tem o realm vazio; não há `redact` de `authorization` em `src/`; a ADR-006 (404) e a `spec/05` (ownership guard → 403) divergem em `GET /providers/:providerId/...` (D4); o profile `auth` do compose de testes quebraria o comando padrão a partir do G5 (D3).
- Evidência: só documentação; nenhum código alterado.
- Commit: `docs(g5): plano de implementação`
- Pendências: aprovação do arquiteto (D1–D12) e texto do `handoff.md`.

### 2026-11-28 15:00 BRT · Claude · G5 passos 0–5 (G5.1–G5.3) — gate G5 concluído
- Feito: aprovação do arquiteto às 14:34 BRT ("aprovo e pode editar o handoff"); `handoff.md` do G5. Keycloak sem profile no compose de testes (D3, ADR-008 ajustada); env de auth em schema próprio; `realm.json` com 3 clients M2M; `TokenVerifierPort` + `KeycloakTokenVerifier` (`jose`); `AuthGuard` global fail-closed, `@Public`, `@Roles`, ownership depois do zod, leitura do provider filtrada (404); 401/403/503 no envelope; suíte G3/G4 com tokens reais; matriz 401/403/404/200/503; `spec/05` alinhada à ADR-006.
- Evidência: do zero (down -v/up): migration:up 0001+0002; test:schema ALL PASSED; test:unit 382 pass; test:integration 121 pass; test:concurrency 9 pass; typecheck, typecheck:tests e check:domain-purity OK. `docs/reviews/2026-11-28-evidencia-g5.md`.
- Commit: `chore(g5): env de auth e keycloak no compose de testes` … `test(g5): matriz de autorização` + `docs(g5): evidência do gate`
- Pendências: revisão do arquiteto e merge na `main` por PR com merge commit.

### 2026-11-28 15:35 BRT · Claude · G6 planejamento
- Feito: conferido que o PR #5 (G5) está na `main` (merge `4b7d53f`); branch `g6-observability` criada a partir dela; plano `docs/plans/2026-11-28-plano-g6.md` (passo 0 + G6.1–G6.4, arquivos, testes, evidência, decisões D1–D14, texto do handoff). README §9 e §12 conferidos contra `design/03`, `design/01` e ADR-001/003/005/011: sem contradição. Achados: não existe rota de reconciliação nem `TransactionRunner` de snapshot; o consumer usa um id novo como `correlationId` (o `design/03` manda usar o `messageId`); `nestjs-pino` está no `package.json` sem uso; a mensagem de `InvalidMoneyError` de `Money.fromStored` inclui o valor (D3); DLQ pela redrive policy não é visível para a app (D9).
- Evidência: só documentação; nenhum código alterado.
- Commit: `docs(g6): plano de implementação`
- Pendências: aprovação do arquiteto (D1–D14) e texto do `handoff.md`.

### 2026-11-28 15:40 BRT · Claude · G6 passo 0 (preparação)
- Feito: aprovação do arquiteto às 15:28 BRT ("Aprovo, pode alterar o handoff e implementar"); `handoff.md` do G6 (commit `docs(g6): plano aprovado e handoff do G6`). `INSTANCE_ID` opcional no env (D4); `nestjs-pino` removido (D1); helper `test/support/metrics.ts` (parser do texto Prometheus, valor/soma/delta).
- Evidência: `bun test test/unit/env-schema-g6.test.ts test/unit/metrics-parser.test.ts` → 8 pass; `typecheck` e `typecheck:tests` OK.
- Commit: `chore(g6): env e helpers de observabilidade`
- Pendências: passos 1–5.

### 2026-11-28 15:55 BRT · Claude · G6 passo 1 (G6.1)
- Feito: pino direto (`src/infrastructure/log.ts`): `level` em texto, `time` ISO, `pid`, `instanceId`, contexto por `AsyncLocalStorage` (`log-context.ts`), `redact` dos campos de D3, escrita síncrona (stdout até info, stderr de warn para cima). `PinoNestLogger` no lugar do Logger do Nest; `error.filter` e `wagering.module` sem template string. Middleware de correlação abre o contexto; `AuthGuard` acrescenta `providerId`; consumer abre contexto por mensagem e usa o `messageId` como `correlationId` (design/03; antes era id novo); workers ganham `correlationId` por ciclo. `InstrumentedWagerProcessor` (application) mede a duração e escreve `wager.decided`/`wager.failed`; controller e consumer passam por ele. Porta `MonotonicClock` e `errorCodeOf` na `application/`.
- Evidência: `bun run test:unit` → 395 pass; `test/integration/logging.test.ts` 4 pass (sem token, `Bearer` ou valores no stdout/stderr; `correlationId` do header e da fila); `bun run test:integration` → 125 pass; typecheck, typecheck:tests e check:domain-purity OK.
- Commit: `feat(g6): logs pino com contexto e redação`
- Pendências: passos 2–5.

### 2026-11-28 16:10 BRT · Claude · G6 passo 2 (G6.2, parte 1)
- Feito: `WagerMetrics` (`src/modules/observability/metrics/`) com `Registry` próprio e as 18 métricas de `design/03` (baldes do D12, sem `collectDefaultMetrics`); `GET /metrics` `@Public`; `MetricsModule` global. `LockObserver` + `LockTiming` na `application/ports.ts`: espera do `FOR UPDATE` e tempo segurado até o fim da transação nos dois use cases que travam a wallet (wallet inexistente não conta como lock); `lockTimeout` no 55P03. Observers ligados a métrica + log em `wagering/infrastructure/wager-observers.ts` (D5, D6, D8); `ResolvePendingReferenceUseCase` devolve `settled` (kind/status de irmãs + a própria) para `wager_transactions_total{source="worker"}`.
- Evidência: `bun run test:unit` → 405 pass (novos: `wager-metrics` confere nomes/tipos/labels contra a tabela, `instrumented-wager-processor`, `lock-timing`); `test/integration/metrics-http.test.ts` 5 pass; process-wager, pending-*, consumer-* 29 pass; typecheck, typecheck:tests e check:domain-purity OK.
- Commit: `feat(g6): métricas prometheus em /metrics`
- Pendências: passos 3–5.

### 2026-11-28 16:25 BRT · Claude · G6 passo 3 (G6.2, parte 2)
- Feito: consumer conta `sqs_retries_total{reason}` e `sqs_dlq_messages_total{reason=errorCode}` (só depois do envio à DLQ confirmado); wallet inexistente e conflito pela fila contam na borda (`InstrumentedWagerProcessor`), não no consumer, para não contar duas vezes. Publisher → `outbox_publish_failures_total`. `MetricsSampler` (5 s, D10) só com OUTBOX_ENABLED/PENDING_WORKER_ENABLED. C5 passa a conferir `inbox_duplicates_total` = 1 na instância sobrevivente (a linha de texto antiga do gancho virou o evento `inbox.duplicate`).
- Evidência: `test/integration/metrics-messaging.test.ts` 7 pass; `c5-crash-before-ack` 1 pass; `bun run test:unit` 405 pass; typecheck e typecheck:tests OK.
- Commit: `feat(g6): métricas de fila, outbox e pendências`
- Pendências: passos 4–5.

### 2026-11-28 16:40 BRT · Claude · G6 passo 4 (G6.3)
- Feito: `POST /wallets/:walletId/reconciliation` (`operator`, 200 mesmo com divergência). `ReconciliationReader` (porta nova em `application/ports.ts`; **desvio do plano**: no lugar de `TransactionRunner.snapshot`, para não quebrar o runner falso de `process-wager.test.ts`) com `MikroOrmReconciliationReader` (`REPEATABLE READ READ ONLY`, `statement_timeout 5s`, uma consulta com `LAG`, soma sem cast + flag de faixa D14). `evaluateReconciliation` puro e `ReconcileWalletUseCase` (não escreve nada; divergência → `reconciliation_mismatch_total` + log `error` sem valores). Docs: `spec/03` (D13/D14), `design/03` (semântica das métricas D5–D10, `instanceId`), `ARCHITECTURE` §13 e §16 (D9, D11).
- Evidência: `test/unit/reconcile-wallet.test.ts` 11 pass; `test/integration/reconciliation.test.ts` 5 pass (20 operações, wallet vazia, divergência forjada no saldo + restauração, cadeia quebrada em transação com rollback, 404/400/403/401); `bun run test:unit` 416 pass; typecheck e check:domain-purity OK.
- Commit: `feat(g6): reconciliação de wallet`
- Pendências: passo 5 (C1 com delta e evidência do zero).

### 2026-11-28 16:00 BRT · Claude · G6 passo 5 (G6.4) — gate G6 concluído
- Feito: C1 confere delta `idempotent_replays_total{source="http"}` = 49 e `wager_transactions_total` = 1; divergência forjada no `reconciliation.test.ts`; `boot-flags` (G4) atualizado para o `metrics-sampler`. Evidência em `docs/reviews/2026-11-28-evidencia-g6.md` (com amostra real de `/metrics`, reconciliação e `wager.decided`); critério de saída do plano marcado.
- Evidência: do zero (down -v/up): migration:up 0001+0002; test:schema ALL PASSED; test:unit 416 pass; test:integration 142 pass; test:concurrency 9 pass; typecheck, typecheck:tests e check:domain-purity OK. Primeira rodada do zero teve 2 falhas no `boot-flags` (lista de workers); corrigido e rodado do zero de novo.
- Commit: `test(g6): delta de replays no C1`, `test(g6): boot-flags com o sampler de gauges`, `docs(g6): evidência do gate`
- Pendências: revisão do arquiteto e merge na `main` por PR com merge commit.

### 2026-11-28 16:15 BRT · Claude · G7 planejamento
- Feito: conferido que o PR #6 (G6) **não** está na `main` (último merge `4b7d53f`, PR #5); branch `g7-delivery` criada de `origin/g6-observability` (`b2e3472`). Plano `docs/plans/2026-11-28-plano-g7.md` (passo 0 + G7.1–G7.5 em 8 commits, arquivos, testes, evidência, decisões D1–D16, texto do handoff). README §13/§14 conferidos contra `design/04`, ADR-001/002/005/008: sem contradição. Achados: `bun test` puro não funciona como evidência (D13); `test:load` aponta para arquivo inexistente e não carrega `.env.test`; F3.1–F3.5 já aplicados, só F3.6 (README) pendente; token do realm dura 300 s (carga precisa renovar, D12).
- Evidência: só documentação; nenhum código alterado.
- Commit: `docs(g7): plano de implementação`
- Pendências: aprovação do arquiteto (D1–D16), texto do `handoff.md` e merge do PR #6 (depois, `git merge origin/main` na `g7-delivery`).

### 2026-11-28 17:20 BRT · Claude · G7 passos 0–7 (G7.1–G7.5) — gate G7 concluído
- Feito: aprovação do arquiteto às 16:16 BRT ("aprovo e pode alterar o handoff e implementar"); `handoff.md` do G7. Scripts `test` (`--timeout 60000`), `test:load`, `smoke` (D13). Gerador `test/load/` (laço fechado, mix 60/30/5/5, valores em string, validação de ledger e reconciliação) + `explain.ts`; testes unitários `load-stats`/`load-scenario`. **Desvio do plano:** drenagem da outbox virou medida, não critério de validade (`fix(g7)`), porque a 1ª rodada mostrou backlog de ~38 mil eventos; sem `tokens.ts` (o `getToken` do suporte já renova 30 s antes do `exp`). Rodada oficial refeita sem `BUN_OPTIONS=--smol`. REPORT com EXPLAIN; achados em ADR-012/ADR-013 *Proposed* (sem código). `scripts/smoke-dev.ts` verde com 3 réplicas. README com guia no topo (enunciado intacto), ARCHITECTURE final, checklist com "Implementado" (0 BLOCKER/MAJOR).
- Evidência: do zero: test:schema ALL PASSED; `bun run test` 582 pass/0 fail; typecheck, typecheck:tests, purity OK; `bun run test:load --scenario all` 3 cenários válidos (`53d712c`); `bun run smoke` 12/12. `docs/reviews/2026-11-28-evidencia-g7.md`.
- Commit: `chore(g7): …` … `docs(g7): evidência do gate`
- Pendências: revisão do arquiteto; decisão das ADR-012/013; merge do PR #6 e depois `git merge origin/main` na `g7-delivery` e PR do G7.

### 2026-11-28 21:10 BRT · Claude · G8 (plano + F1–F13) — gate G8 concluído
- Feito: plano `docs/plans/2026-11-28-plano-g8.md` cobrindo revisão A (M1–M6, B1–B5), revisão B (G1–G3, M1–M3, B1–B2) e conformidade (D-01…D-07, menos D-06). Erros de conexão transitórios e `INVARIANT` por classe SQLSTATE; timeouts de cliente e `idle_in_transaction_session_timeout`; consumer com pausa por probe, ordem do grupo e heartbeat; portão por wallet e health com pool próprio; ADR-014 e dono da wallet (migration 0003); primeira reversão vence no fluxo principal; 23505 no worker; inbox por provider; logs do knex sem SQL; testes herméticos; docs. O registro de que G6/G7 já estão na `main` (revisão A B5) fica no "Estado atual" acima; a correção da branch `review-conformidade` não foi mesclada.
- Evidência: do zero (down -v/up): migration:up 0001–0003; test:schema ALL PASSED; `env -u BUN_OPTIONS bun run test` 626 pass/0 fail; typecheck, typecheck:tests, purity OK; repros r1–r4/r7 da revisão B com o comportamento corrigido. Cada teste novo foi rodado contra o `src/` da `main` antes e falhou.
- Commit: `docs(g8): plano …` … `docs(g8): evidência do gate`
- Pendências: revisão do arquiteto; push/PR; texto do `handoff.md`; ADR-012/013.

### 2026-11-28 21:50 BRT · Claude · G8 (reversão depois de resultado + carga)
- Feito: pedido do arquiteto ("rejeitar qualquer liquidação depois da primeira na mesma BET") estendido às reversões: REFUND/ROLLBACK de BET com WIN/LOSS `PROCESSED` não desfeito → `REFERENCE_ALREADY_SETTLED` (ADR-007 R1 promovido; `hasActiveSettlement`); ROLLBACK do WIN libera o REFUND.
- Evidência: `bun run test` 634 pass/0 fail; `test:load --scenario all` 3 cenários válidos (A 320, B 128,5, C 269,9 ops/s); outbox de C não drenou em 900 s (ADR-012). `docs/reviews/2026-11-28-evidencia-g8.md` §4–5.
- Commit: `feat(g8): BET com resultado não volta …` · `docs(g8): evidência da regra de reversão e da carga`
- Pendências: as mesmas da entrada anterior.

### 2026-11-28 22:20 BRT · Claude · G8 (handoff, PR #8, ADR-012/013)
- Feito: `handoff.md` do G8 com o "aprovo" de 21:37 BRT; push e PR #8 (card às 21:40). ADR-012/013 aceitas ("aprovo" de 21:40): ADR-012 passo 1 (`PollingLoop` com `'more'`, sem espera depois de lote cheio e todo publicado) e passo 2 (migration 0004, `ix_outbox_pending`); ADR-013 só status.
- Evidência: `bun run test` 637 pass/0 fail; test:schema ALL PASSED; EXPLAIN com Index Scan (0,09 ms); `test:load --scenario all` válido, drenagem 1 235–2 530 ev/s (era ≈ 40/instância), lag máx. 29–35 s. Evidência §6.
- Commit: `feat(g8): ADR-012 passos 1 e 2 …`
- Pendências: revisão/merge do PR #8; passo 3 da ADR-012 se o arquiteto quiser lag < 5 s sob carga.
