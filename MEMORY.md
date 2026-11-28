# MEMORY.md — memória compartilhada entre agentes

> Contexto de trabalho para qualquer modelo (Claude, Gemini, 6.2 Sol, Codex…).
> **Não é fonte de decisão**: regras em `AGENTS.md`, decisões em `docs/adrs/`, escopo em `docs/gates/handoff.md`, passos em `docs/gates/roadmap.md`.
> Protocolo de atualização: seção "Memória compartilhada" do [`AGENTS.md`](AGENTS.md).

## Estado atual
<!-- Reescreva esta seção inteira ao fim de cada sessão. Máx. ~30 linhas. -->

- **Atualizado em:** 2026-11-28 08:51 BRT · por: Codex
- **Branch:** `test/g3-persistence` (a partir de `g3-persistence` em `eda0c06`).
- **Gate:** G0, G1 e G2 fechados e em `main`. G3 ainda **não autorizado** no `handoff.md` (arquiteto precisa atualizar)
- **Última base verificada:** `eda0c06`, com `4827a6c` no histórico. `bun run test:unit` → 210 pass; matrizes de mutações → 66/69 e 73/75.
- **Imagens:** postgres:16.16-alpine · localstack/localstack:4.14.0 (sem token) · quay.io/keycloak/keycloak:26.6.2 · oven/bun:1.4.5-slim
- **Libs:** NestJS 12.6.3 · MikroORM 6.6.20 · @aws-sdk/client-sqs 3.1179.0 · zod 4.6.7 · TypeScript 7.0.2 · Bun 1.4.5
- **Como rodar:** testes → `docker compose -f docker-compose.test.yml up -d --wait` + `bun run migration:up` + `bun run test:schema`; dev → `docker compose up -d --wait --scale app=3` (nesta máquina `env APP_PORTS=3100-3102 …`, porta 3000 ocupada)
- **Próximo passo:** handoff do G3 (começa pela migration 0002, `spec/02`); triagem da revisão do G1 em `docs/reviews/2026-11-28-revisao-g1.md`
- **Pendências do plano de correção:** F3.6 (README do projeto) no G7
- **Experimento:** a suíte de 210 casos detectou 2 das 20 mutações adicionais. Uma cópia com 14 testes propostos detectou 20. [Evidência local](docs/reviews/2026-11-28-cobertura-unitaria-g3-persistence.md).
- **Patch de testes:** 14 casos complementares conferidos em cópia da branch. [Patch](docs/reviews/2026-11-28-cobertura-unitaria-g3-persistence.patch).
- **Bloqueios:** handoff do G3. A análise e as correções dos testes do G3 foram adiadas pelo usuário até a implementação.

## Aprendizados e armadilhas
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
- `tsconfig.json` não inclui `test/`: o `typecheck` não checa testes. Para checar, use um tsconfig temporário que estenda o principal com `test/unit` e `test/support`.

## Log
<!-- Só acrescente no FIM. Nunca edite ou apague entradas antigas. Formato fixo abaixo.
### AAAA-MM-DD HH:MM BRT · <modelo> · <gate/passo>
- Feito: …
- Evidência: `<comando>` → <resultado resumido>
- Commit: <hash ou "não commitado">
- Pendências: …
-->

[Entradas do G0](docs/memory/log-2026-11-28.md)

### 2026-11-28 06:35 BRT · Claude · G1 (planejamento)
- Feito: plano de implementação do G1 em `docs/plans/2026-11-28-plano-g1.md` (8 passos; metade A "banco de testes" antes da metade B "app/health"; escolhas E1–E7 aguardando aprovação: `.env.test` versionado, `migration:*` com `.env.test`, serviço `migrate` one-shot no dev, MikroORM ^6 com `migrationsList`, portas `3000-3002`, `tsconfig.include` com scripts/migrations, pastas `src/config` e `src/database`). Link no roadmap G1.
- Evidência: só documentação; nada implementado.
- Commit: não commitado.
- Pendências: arquiteto aprovar o plano e E1–E7; definir branch de código (discussão main/code/docs).

### 2026-11-28 06:50 BRT · Claude · G1 passo 1 (dependências)
- Feito: plano G1 aprovado (E1–E7) e commitado na branch `g1-infra`. `bun add`: @nestjs/{core,common,platform-express} 12.6.3, reflect-metadata 0.2.2, rxjs 7.8.2, @mikro-orm/{core,postgresql,migrations} 6.6.20, @aws-sdk/client-sqs 3.1179.0, pino 10.4.0, nestjs-pino 5.3.2, prom-client 15.1.3, jose 6.2.18, zod 4.6.7; dev: typescript 7.0.2, @types/bun 1.4.5. `tsconfig`: `types: ["bun"]`, `include` com `scripts/**` e `migrations/**` (E6). `bun.lock` versionado.
- Evidência: `bun run typecheck` → sem erros · `bun run test:unit` → 153 pass, 0 fail · `bun run check:domain-purity` → OK (17 files).
- Commit: `chore(g1): dependências e tsconfig bun`
- Pendências: passo 2 (compose de testes + filas).

### 2026-11-28 06:58 BRT · Claude · G1 passos 3+4 (compose de testes + filas)
- Feito: `docker-compose.test.yml` (`name: wagering-test`, sem app; postgres:16.16-alpine em 55432/tmpfs; localstack/localstack:4.14.0 em 14566 com `SERVICES=sqs`; quay.io/keycloak/keycloak:26.6.2 no profile `auth` em 18080/19000); `infra/localstack/init-sqs.sh` (+x, idempotente); `infra/keycloak/realm.json` mínimo; `.env.test` versionado (`!.env.test` no `.gitignore`, E1).
- Evidência: `docker compose -f docker-compose.test.yml up -d --wait` → PG e LocalStack healthy (~40 s com pull), Keycloak ausente · `awslocal sqs list-queues` → 3 filas · `get-queue-attributes` → `maxReceiveCount` "5", `FifoQueue` true · rodar o init de novo → OK (idempotente) · `--profile auth up -d --wait keycloak` → healthy em ~54 s, issuer `http://localhost:18080/realms/wagering`.
- Commit: `feat(g1): compose de testes e filas SQS`
- Pendências: passo 3 do plano (MikroORM + migration 0001).

### 2026-11-28 07:05 BRT · Claude · G1 passo 7 (MikroORM + Migration0001Initial)
- Feito: `src/database/mikro-orm.config.ts` (`createOrmConfig(url)`: `entities: []`, `warnWhenNoEntities: false`, Migrator com `migrationsList` explícito, `transactional`/`allOrNothing`, `snapshot: false`, timeouts curtos de pool/conexão); `migrations/Migration0001Initial.ts` lê `migrations/sql/0001_initial.{up,down}.sql` inteiro num único `addSql` (SQL não copiado); `scripts/migrate.ts` (`up` / `down` até zero; aborta com `NODE_ENV=test` fora de `:55432/wagering_test`); scripts `migration:up`/`migration:down` com `.env.test` (E2).
- Evidência: `bun run migration:up` → Applied Migration0001Initial · `migration:down` → Reverted, executadas [] · `migration:up` → Applied · `migration:up` de novo → nada a fazer · `psql \dt` → wallets, wager_transactions, wallet_ledger_entries, inbox_messages, outbox_messages, mikro_orm_migrations · `env NODE_ENV=test DATABASE_URL=…:5432/wagering bun scripts/migrate.ts down` → abortado, exit 1 · `bun run typecheck` OK.
- Commit: `feat(g1): mikroorm e migration 0001`
- Pendências: passo 4 do plano (`test:schema`).

### 2026-11-28 07:10 BRT · Claude · G1 passo 8 (`test:schema` seguro)
- Feito: `scripts/test-schema.ts` (aborta sem executar SQL se `DATABASE_URL` não contiver `:55432/wagering_test`; `psql` via `docker compose -f docker-compose.test.yml exec -T postgres` com o arquivo no stdin; exige `SCHEMA CHECK: ALL PASSED`); `test:schema` = `bun --env-file=.env.test scripts/test-schema.ts`. Metade A do critério de saída fechada.
- Evidência: `bun run test:schema` → 22 checagens `NOTICE: ok [235xx]`, `SCHEMA CHECK: ALL PASSED`, exit 0 · `env DATABASE_URL=postgres://wagering:wagering@localhost:5432/wagering bun run scripts/test-schema.ts` → abortado sem executar SQL, exit 1.
- Commit: `feat(g1): test:schema só no banco de testes`
- Pendências: passo 5 do plano (bootstrap Nest + config zod).

### 2026-11-28 06:57 BRT · Claude · G1 passo 5 (bootstrap Nest + config zod)
- Feito: `src/main.ts` (`reflect-metadata` primeiro, `enableShutdownHooks`, warn quando `FAULT_INJECT` ativo); `src/app.module.ts`; `src/config/env.schema.ts` (zod: env, URLs, filas `.fifo`, `LOG_LEVEL`, flags de design/02 com default `true`, `FAULT_INJECT` só com `NODE_ENV=test` — design/02 linha 82, mais estrito que o "proibido em produção" do plano); `src/config/config.module.ts` (`@Global`, provider `APP_CONFIG`, `process.exit(1)` com `z.prettifyError`); `src/database/database.module.ts` (provider `MikroORM` com `connect: false` para a app subir mesmo com o PG fora, `orm.close` no shutdown). Scripts `start` / `start:test`.
- Evidência: `bun run start:test` → "Nest application successfully started", porta 13000 · `env DATABASE_URL=nao-e-url bun --env-file=.env.test src/main.ts` → "Invalid URL → at DATABASE_URL", exit 1 · `env NODE_ENV=production FAULT_INJECT=crash_after_commit_before_ack …` → "FAULT_INJECT só é permitido com NODE_ENV=test", exit 1 · `bun run typecheck` OK. DI do Nest 12 sob Bun funcionou com `@Inject(TOKEN)` explícito.
- Correção: os horários das 3 entradas anteriores desta sessão (06:58, 07:05, 07:10) foram estimados errado; os reais são ~06:52, ~06:54 e ~06:55 BRT.
- Commit: `feat(g1): bootstrap nest e config validada`
- Pendências: passo 6 do plano (HealthModule).

### 2026-11-28 06:59 BRT · Claude · G1 passo 6 (HealthModule)
- Feito: `src/modules/observability/health/` (module, controller, service). `/health/live` → `{status:"ok"}` sem dependências; `/health/ready` roda PG (`orm.em.fork().getConnection().execute('select 1')`) e SQS (`GetQueueUrl` uma vez + `GetQueueAttributes` da `wager-transactions.fifo`, `SQSClient` próprio com `maxAttempts: 1`) em paralelo, timeout de 1,5 s por checagem; 503 via `ServiceUnavailableException(relatório)` (sem `@types/express`), detalhe `{status, latencyMs, error?}` por dependência.
- Evidência (app no host, compose de testes): live 200 · ready 200 · `stop postgres` → 503 em 8 ms (`ECONNREFUSED`) · `start` → 200 na 3ª tentativa · `stop localstack` → 503 em 6 ms · `start` → 200 após ~11 s · `pause postgres localstack` → 503 em 1,5 s (`timeout expired` / `timeout após 1500 ms`) · `unpause` → 200.
- Incidente: um `pkill -f "src/main.ts"` meu matou o processo do container `agentes-agentes-1` (outro projeto); a restart policy o trouxe de volta healthy. Reportado ao usuário.
- Commit: `feat(g1): health live/ready`
- Pendências: passo 7 do plano (Dockerfile + compose de dev).

### 2026-11-28 07:03 BRT · Claude · G1 passo 2 (Dockerfile + compose de dev)
- Feito: `Dockerfile` (`oven/bun:1.4.5-slim`, `bun install --frozen-lockfile --production`, copia src/migrations/scripts/tsconfig, `USER bun`); `.dockerignore`; `docker-compose.yml` (postgres:16.16-alpine com volume `pgdata`, localstack:4.14.0, keycloak:26.6.2 em 8080/9000 com `KC_HOSTNAME=http://localhost:8080`, serviço one-shot `migrate` (E3), `app` sem `container_name`, portas `${APP_PORTS:-3000-3002}:3000` (E5 + override), `depends_on` healthy/`service_completed_successfully`, healthcheck por `bun -e fetch(/health/ready)`); `.env.example`.
- Desvio do plano: variável `APP_PORTS` (padrão igual ao plano) porque a porta 3000 desta máquina está ocupada por outro projeto.
- Evidência: `docker compose config --quiet` OK · `env APP_PORTS=3100-3102 docker compose up -d --wait --scale app=3` → todos healthy em ~33 s, `migrate` Exited (0) com "Applied Migration0001Initial" · `/health/ready` em 3100, 3101, 3102 → 200.
- Commit: `feat(g1): compose de dev com app escalável`
- Pendências: passo 8 (evidência completa).

### 2026-11-28 07:03 BRT · Claude · G1 passo 9 (evidência completa do gate)
- Feito: evidência do critério de saída rodada do zero (`down -v` nos dois compose); roadmap G1.9 `[x]`, cabeçalho do G1 ✅; status do plano G1 = aprovado/implementado.
- Evidência parte A (compose de testes): `docker compose -f docker-compose.test.yml down -v` → `up -d --wait` → PG e LocalStack healthy (Keycloak ausente) · `bun run migration:up` → Migration0001Initial · `bun run test:schema` → exit 0, 22 `ok`, `SCHEMA CHECK: ALL PASSED` · `bun run migration:down` → executadas [] · `bun run migration:up` → executadas [Migration0001Initial].
- Evidência parte B (compose de dev, `env APP_PORTS=3100-3102`): `docker compose down -v` → `up -d --wait --scale app=3` → 3 apps healthy em ~33 s, `migrate` Exited (0) · live 200 · ready 200 · `stop postgres` → 503 em 9 ms · `start` → 200 após 2 s · `stop localstack` → 503 em 7 ms · `start` → 200 após 11 s · 3100/3101/3102 ready 200. Sequência: `200 200 503 200 503 200`.
- Regressão: `bun run typecheck` OK · `bun run test:unit` → 153 pass, 0 fail · `bun run check:domain-purity` → OK (17 files) · `git diff docs/architecture..HEAD -- 'src/**/domain/**' src/shared test/unit migrations/sql` vazio.
- Correção: a entrada "07:03 · G1 passo 2" foi registrada ~2 min adiantada (real ~07:01).
- Desvios do plano: `FAULT_INJECT` só com `NODE_ENV=test` (design/02; plano dizia "proibido em produção"); `APP_PORTS` no compose de dev; 503 via `ServiceUnavailableException` (sem `@types/express`); `connect: false` no ORM da app.
- Commit: `docs(g1): evidência do gate`
- Pendências: revisão do arquiteto; push/PR da `g1-infra` só com autorização; handoff do G3.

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

### 2026-11-28 08:50 BRT · Codex · G2 (experimento em g3-persistence)
- Feito: criei `test/g3-persistence` a partir de `eda0c06`. Comparei três matrizes antes e depois de `4827a6c` e preparei 14 testes complementares em cópia isolada. A [evidência](docs/reviews/2026-11-28-cobertura-unitaria-g3-persistence.md) ficou na branch local.
- Evidência: `bun run test:unit --coverage --reporter=dots` → 153 pass / 95,07% antes, 210 pass / 98,14% depois e 224 pass / 98,89% na proposta. Matrizes → 33/69 e 49/75 antes, 66/69 e 73/75 depois. Matriz adicional → 2/20 antes e depois, 20/20 na proposta. `typecheck`, `check:domain-purity`, TypeScript estrito com os testes e `git apply --check` do patch passaram.
- Commit: este commit (`docs(test): registra experimento unitário local na g3-persistence`).
- Pendências: análise e correções dos testes após a implementação do G3, a pedido do usuário.

### 2026-11-28 08:51 BRT · Codex · G2 (compartilhamento dos testes complementares)
- Feito: versionei o patch de 14 casos e acrescentei instrução de reprodução ao review em `test/g3-persistence`.
- Evidência: `git apply --check` → exit 0 · apliquei o patch em cópia isolada e rodei `bun run test:unit --reporter=dots` → 224 pass, 0 fail.
- Commit: este commit (`docs(test): disponibiliza os testes complementares do experimento`).
- Pendências: análise e correções dos testes depois da implementação do G3.
