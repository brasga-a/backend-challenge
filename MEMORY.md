# MEMORY.md — memória compartilhada entre agentes

> Contexto de trabalho para qualquer modelo (Claude, Gemini, 6.2 Sol, Codex…).
> **Não é fonte de decisão**: regras em `AGENTS.md`, decisões em `docs/adrs/`, escopo em `docs/gates/handoff.md`, passos em `docs/gates/roadmap.md`.
> Protocolo de atualização: seção "Memória compartilhada" do [`AGENTS.md`](AGENTS.md).

## Estado atual
<!-- Reescreva esta seção inteira ao fim de cada sessão. Máx. ~30 linhas. -->

- **Atualizado em:** 2026-11-28 08:51 BRT · por: Codex
- **Branch:** `test/g1-infra`, experimento local a partir de `g1-infra` em `71eba63` (mesmo commit da referência local `origin/g1-infra`).
- **Gate:** G1 (infra + esqueleto) **implementado**; G1.1–G1.9 `[x]` no roadmap; aguarda revisão do arquiteto e atualização do `handoff.md`
- **Último commit verde do G1:** `71eba63` (`docs(g1): evidência do gate`); critério de saída A e B verdes, regressão G2 verde na base.
- **Experimento:** `/health/live` retorna 404 nesta branch; a rota temporária `/health/liveness` retorna 200. A suíte unitária segue verde. A revisão reproduziu 75 mutações isoladas. A suíte original detectou 49 e a cópia com 26 testes complementares detectou 73. O review também registra as checagens de infraestrutura do G1 e os testes fora do ciclo executado. [Evidência](docs/reviews/2026-11-28-cobertura-unitaria-g2.md).
- **Imagens:** postgres:16.16-alpine · localstack/localstack:4.14.0 (sem token) · quay.io/keycloak/keycloak:26.6.2 · oven/bun:1.4.5-slim
- **Libs:** NestJS 12.6.3 · MikroORM 6.6.20 · @aws-sdk/client-sqs 3.1179.0 · zod 4.6.7 · TypeScript 7.0.2 · Bun 1.4.5
- **Como rodar:** testes → `docker compose -f docker-compose.test.yml up -d --wait` + `bun run migration:up` + `bun run test:schema`; dev → `docker compose up -d --wait --scale app=3` (nesta máquina `env APP_PORTS=3100-3102 …`, porta 3000 ocupada)
- **Próximo passo:** aguardar handoff do G3 (começa pela migration 0002, `spec/02`); ADRs 009/010/011 Accepted
- **Pendências do plano de correção:** F3.6 (README do projeto) no G7
- **Reviews:** os dois arquivos do G1/G2 foram versionados em `docs/architecture` no commit `712342c`. As referências de infraestrutura apontam para a entrega do G1 em `71eba63`.
- **Patch de testes:** 26 casos complementares conferidos em cópia da branch. [Patch](docs/reviews/2026-11-28-cobertura-unitaria-g2.patch).
- **Bloqueios:** nenhum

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

### 2026-11-28 07:34 BRT · Codex · G1 (experimento pós-gate)
- Feito: branch local `test/g1-infra` a partir de `71eba63`. `git status` mostrou `g1-infra` alinhada à referência local `origin/g1-infra`, em divergência com a descrição anterior de commits só locais. Renomeada a rota de liveness na branch experimental.
- Evidência: `bun run test:unit` → 153 pass, 0 fail na base e na branch; `bun run typecheck` → exit 0. Smoke HTTP local → `/health/live` 200 na base e 404 na branch; `/health/liveness` 200 na branch. `bun run test:unit` em cópia temporária com incremento de versão da wallet de 2 em vez de 1 → 148 pass, 5 fail, exit 1.
- Commit: este commit (`test(g1): introduz regressão de liveness`).
- Pendências: revisão do G1 e handoff do G3.

### 2026-11-28 07:41 BRT · Codex · G2 (experimento de cobertura pós-gate)
- Feito: apliquei 75 mutações isoladas sobre regras do domínio e escrevi 26 testes complementares em uma cópia temporária. Registrei a [evidência](docs/reviews/2026-11-28-cobertura-unitaria-g2.md) nesta branch experimental.
- Evidência: `bun run test:unit --coverage --reporter=dots` → 153 pass e 95,07% de linhas na branch, 179 pass e 98,49% na cópia com os testes. A matriz passou de 49 para 73 mutações detectadas. As 2 restantes preservaram a rejeição por moeda nos casos exercitados. `bun run typecheck`, checagem estrita do novo arquivo e `git apply --check` do patch → exit 0.
- Commit: este commit (`docs(test): registra cobertura unitária do G2`).
- Pendências: aplicação dos testes no G2 requer aprovação conforme o handoff.

### 2026-11-28 07:49 BRT · Codex · G1/G2 (review de cobertura)
- Feito: acrescentei ao [review unitário](docs/reviews/2026-11-28-cobertura-unitaria-g2.md) a evidência de testes fora do domínio do G1 e os cenários fora do ciclo já implementado, incluindo as automações propostas do G1, C1–C8 e os testes dos gates G3–G7.
- Evidência: `bun run test:unit --reporter=dots` → 153 pass, 0 fail · `bun run typecheck` e `docker compose config --quiet` nas duas configurações → exit 0. Cenários de runtime documentados com base na evidência já registrada.
- Commit: este commit (`docs(test): documenta testes fora do domínio`).
- Pendências: automações e suítes complementares seguem seus escopos de gate.

### 2026-11-28 07:53 BRT · Codex · G1/G2 (publicação dos reviews)
- Feito: preparei `712342c` em `docs/architecture` com os dois reviews solicitados e os links de infraestrutura fixados na entrega do G1 em `71eba63`.
- Evidência: `git diff --cached --check` → exit 0 · 167 links conferidos nos commits correspondentes · `bun run test:unit --reporter=dots` → 153 pass, 0 fail · `bun run check:domain-purity` → OK (17 arquivos).
- Commit: este commit (`docs(review): registra revisão do G1 e ajusta referências`).
- Pendências: revisão do arquiteto e handoff do G3.

### 2026-11-28 08:51 BRT · Codex · G2 (compartilhamento dos testes complementares)
- Feito: versionei o patch de 26 casos e acrescentei instrução de reprodução ao review em `test/g1-infra`.
- Evidência: `git apply --check` → exit 0 · apliquei o patch em cópia isolada e rodei `bun run test:unit --reporter=dots` → 179 pass, 0 fail.
- Commit: este commit (`docs(test): disponibiliza os testes complementares do experimento`).
- Pendências: análise e correções dos testes depois da implementação do G3.
