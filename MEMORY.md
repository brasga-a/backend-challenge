# MEMORY.md — memória compartilhada entre agentes

> Contexto de trabalho para qualquer modelo (Claude, Gemini, 6.2 Sol, Codex…).
> **Não é fonte de decisão**: regras em `AGENTS.md`, decisões em `docs/adrs/`, escopo em `docs/gates/handoff.md`, passos em `docs/gates/roadmap.md`.
> Protocolo de atualização: seção "Memória compartilhada" do [`AGENTS.md`](AGENTS.md).

## Estado atual
<!-- Reescreva esta seção inteira ao fim de cada sessão. Máx. ~30 linhas. -->

- **Atualizado em:** 2026-11-28 22:45 BRT · por: Claude
- **Branch:** `docs-architecture` (de `main` em `1314849`, merge do PR #10 `docs-entrega`), PR com merge commit na `main` a pedido do arquiteto ("SIm")
- **Gate:** G0–G9 na `main` (G9 PR #9, merge `85e2489`). `docs-entrega` só atualiza docs de entrega (README, ARCHITECTURE §15, REPORT da carga)
- **Decisões de negócio do arquiteto:** ADR-014 (um resultado por BET), ADR-007 R1 (BET com resultado não volta), ADR-006 § Dono da wallet (1º provider que operar). ADR-012/013 Accepted
- **Último commit verde:** `85e2489`. Verificação do README num clone limpo: test:schema ok; unit 470 + integração 160 + concorrência 9 = 639 pass; typecheck, typecheck:tests, purity ok; dev 3 réplicas + `bun run smoke` 12/12; `test:load --scenario hot --duration 30` válido (163,5 ops/s, lag 0,1 s)
- **Imagens/libs:** sem mudança desde o G7 (postgres 16.16, localstack 4.14.0, keycloak 26.6.2, bun 1.4.5, MikroORM 6.6.20, pg 8.20)
- **Como rodar:** testes → compose de testes `up -d --wait` + `bun run migration:up` + `bun run test`; dev → `docker compose up -d --wait --scale app=3` + `bun run smoke` + `docker compose down -v`
- **Credenciais de dev:** clients `provider-a`, `provider-b`, `operator-cli`, secret `<client>-dev-secret`
- **Próximo passo:** entrega do desafio; nada obrigatório em aberto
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
- Publisher da outbox: até o G8 esperava 200 ms entre ciclos mesmo com lote cheio (teto ≈ 40 eventos/s por instância); desde o G8/G9 não espera com lote cheio e roda 3 laços por instância (ADR-012).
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

> Entradas de G0 a G7 (05:40–17:20 BRT): [`docs/memory/log-2026-11-28.md`](docs/memory/log-2026-11-28.md).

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

### 2026-11-28 22:30 BRT · Claude · G9 (ADR-012 passo 3) + verificação final
- Feito: merge do PR #8 (G8) na `main` com merge commit (`f7c9367`), pedido do arquiteto via coordenador. Branch `g9-outbox-concurrency`: `OutboxPublisher` com `lanes` (3 `PollingLoop` concorrentes, cada um com seu claim `SKIP LOCKED`), pool do publisher = laços + 1 (por instância 10 + 4 + 2 = 16; 3 instâncias = 48 de 100). Confronto README §5/§14 × código: nenhuma falha eliminatória aberta.
- Evidência: do zero (down -v/up): migrations 0001–0004 sobem/descem; test:schema ALL PASSED; `bun run test` 639 pass/0 fail; typecheck, typecheck:tests, purity OK; `test:load --scenario all` válido (A 342,6 / B 134,1 / C 239,8 ops/s; outbox lag máx. 1,6 / 0,2 / 0,2 s); `bun run smoke` 12/12 com 3 réplicas (imagem construída com a CA do proxy). `test/unit/outbox-lanes.test.ts` falha na `main` (1 fail) e passa no G9.
- Commit: `feat(g9): publisher da outbox com 3 laços …` · `docs(g9): evidência final`
- Pendências: revisão e merge do PR do G9.

### 2026-11-28 22:35 BRT · Claude · pós-G9 (verificação do README para a entrega)
- Feito: README seguido do zero num clone limpo da `main` (`85e2489`); enunciado no README igual ao original (`diff` vazio contra `6418ab9^`). Correções de texto desatualizado: README (estado G0–G9, migrations 0001 a 0004, números da carga do G9 e ADR-012 resolvida, `docker compose down -v` do dev), ARCHITECTURE §15 (números do G9), `test/load/REPORT.md` (seção "Rodada final (G9)" no topo; rodada do G7 mantida como histórico).
- Evidência: test:schema ALL PASSED; test:unit 470 pass; test:integration 160 pass; test:concurrency 9 pass; typecheck, typecheck:tests, purity OK; `docker compose up -d --wait --scale app=3` (imagem com a CA do proxy) + `bun run smoke` 12/12; curl manual do README → 201; `test:load --scenario hot --duration 30` VÁLIDA (163,5 ops/s, p99 306 ms, lag 0,1 s).
- Commit: `docs: README e relatório de carga atualizados para a entrega`
- Pendências: nenhuma.

### 2026-11-28 22:45 BRT · Claude · pós-G9 (ARCHITECTURE.md para a entrega)
- Feito: PR #10 (`docs-entrega`) mergeado na `main` (`1314849`). ARCHITECTURE.md: índice das 14 ADRs e nota sobre siglas (Gn, Dn, revisões) no topo; diagrama do §1 sem o provider duplicado; §3 migrations 0001 a 0004; §4 cita a ADR-003; §5.1 "Garantias no banco" (constraints, índices parciais e triggers por migration, incluindo ledger append-only e terminal imutável); §10 "Shutdown gracioso" (consumer, publisher, worker) e "Cenários de falha" (falha → comportamento → teste); hot wallet 134 ops/s (G9); interpretação 5 cita ADR-011. Numeração das seções mantida (outros docs citam §N).
- Evidência: só documentação; links do ARCHITECTURE conferidos; nomes de constraints/triggers conferidos contra `migrations/sql/0001–0004` e `test/schema/schema-check.sql`; nomes de testes conferidos em `test/integration` e `test/concurrency`.
- Commit: `docs(architecture): garantias no banco, cenários de falha, shutdown e índice das ADRs`
- Pendências: nenhuma.
