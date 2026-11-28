# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.

## Gate atual: G1 — Infra e esqueleto

### Autorizado
- `package.json` (Bun), `tsconfig.json` estrito, ESLint/Prettier mínimos.
- `docker-compose.yml` e `docker-compose.test.yml` com postgres 16, localstack (sqs), keycloak 26 (realm mínimo pode ficar vazio até G5), app.
- `infra/localstack/init-sqs.sh` criando `wager-transactions.fifo`, `wager-transactions-dlq.fifo` (redrive `maxReceiveCount=5`), `wagering-events.fifo`.
- Bootstrap NestJS, `ConfigModule` com validação de env, `HealthModule` (`/health/live`, `/health/ready`).
- MikroORM + migrations exatamente como `spec/02-database.md`.
- Testes de schema listados em `spec/02-database.md`.
- Estrutura de pastas de `ARCHITECTURE.md §3` (pastas vazias com `.gitkeep` são aceitáveis).

### Não autorizado ainda
- Regras de negócio, use cases, consumer, outbox, auth.

### Fontes
`ARCHITECTURE.md §2–3`, `spec/02-database.md`, `design/02-messaging.md` (seção Infra local), `design/04-testing.md` (comandos).

### Critério de saída
Evidência do G1 em `gates/README.md`.
