# Handoff — fatia autorizada atual

> Agentes: implemente **somente** o que está aqui. Ao fechar o gate, o arquiteto atualiza este arquivo.
> Atualizado em 2026-11-28 11:20 BRT por pedido escrito do arquiteto ("Atualize o handoff"), após o merge do G3 na `main` (PR #3).
> Atualizado em 2026-11-28 11:38 BRT por pedido escrito do arquiteto ("Aprovo do D1 a D12, pode alterar o handoff e implementar"): plano do G4 aprovado.
> Atualizado em 2026-11-28 14:34 BRT por pedido escrito do arquiteto ("aprovo e pode editar o handoff"), após o merge do G4 na `main` (PR #4): plano do G5 aprovado.

## Estado

| Gate | Situação |
|---|---|
| G0 docs | ✅ fechado |
| G1 infra | ✅ fechado — merge na `main` (PR #2); evidência no Log do `MEMORY.md` |
| G2 domínio | ✅ fechado — `bun run test:unit` (210 testes após o reforço por mutation testing), `bun run check:domain-purity`, `tsc` estrito OK |
| Schema SQL | ✅ `migrations/sql/0001_initial.{up,down}.sql` validado em PG16 (`test/schema/schema-check.sql`) |
| G3 persistência + HTTP | ✅ fechado — merge na `main` (PR #3); evidência em `docs/reviews/2026-11-28-evidencia-g3.md` |
| G4 mensageria e falhas | ✅ fechado — merge na `main` (PR #4, `674d3bd`); evidência em `docs/reviews/2026-11-28-evidencia-g4.md` |
| **G5 auth** | 🔨 **autorizado agora** (branch `g5-auth`) |

## G5 — Auth (autorizado)

Passo a passo: `roadmap.md` § G5 (G5.1–G5.3). Decisões já tomadas: ADR-006 (Keycloak, client credentials, política de leitura), `spec/05-auth.md`, ADR-010 (contrato de erro), ADR-011 D10 (fila fora da auth). Plano aprovado: [`docs/plans/2026-11-28-plano-g5.md`](../plans/2026-11-28-plano-g5.md) (D1–D12 na recomendação).

### Fazer
- `infra/keycloak/realm.json` completo: papéis `provider`/`operator`, clients `provider-a`, `provider-b`, `operator-cli` (`client_credentials`, claim `provider_id`, audience `wagering-api`, lifespan 300 s).
- `TokenVerifierPort` + `KeycloakTokenVerifier` (`jose`, JWKS remoto com cache, `iss`/`aud`/`exp`, RS256); JWKS inacessível → 503 `TRANSIENT_UNAVAILABLE` (D2).
- `AuthGuard` global fail-closed, `@Public()` (health), `@Roles(...)`; 401 `UNAUTHENTICATED` com `WWW-Authenticate: Bearer`, 403 `FORBIDDEN` (D1).
- Ownership no `POST /wagering/transactions` depois da validação zod (D5); leituras do provider filtradas por `provider_id`, de outro provider → 404, inclusive em `GET /providers/:providerId/...` (D4); wallet/ledger só `operator`.
- Keycloak sem profile no `docker-compose.test.yml` (D3), com ajuste de uma linha na ADR-008 e na `spec/05`; `spec/05` corrigida para o 404 do D4.
- Redação de `authorization` nos logs (D12).
- Suíte G3/G4 com tokens reais via helpers (D10) e matriz 401/403/404/200/503 (passo 5 do plano).

### Pode tocar
- `src/modules/auth/` (novo), `src/http/`, controllers, `app.module.ts`, `config/env.schema.ts`.
- `TransactionQueries` e o repositório de transações (leitura filtrada por provider).
- `infra/keycloak/realm.json`, `docker-compose*.yml`, `.env.test`, `.env.example`.
- `test/support/` e as chamadas HTTP dos testes existentes (só para passar token); arquivos novos em `test/unit/`.

### Não fazer ainda
Métricas e reconciliação (G6), README final e teste de carga (G7), auth na fila (ADR-006 R6, ADR-011 D10), placeholders de secret e trava de produção (ADR-006 R7), introspecção de token (R8).

### Não tocar
`src/**/domain/**`, `src/shared/**` e os arquivos existentes de `test/unit/**`. Mudança exige aprovação do arquiteto.

### Regras específicas do G5
- Todo teste de integração e concorrência que cria wallet termina em `assertLedgerConsistent`. Testes de infraestrutura que não criam wallet estão dispensados.
- Tokens reais do Keycloak do compose de testes; sem variável de "desligar auth".
- Nenhum token nem header `Authorization` em log.

### Critério de saída
Compose de testes do zero (agora com Keycloak):
`docker compose -f docker-compose.test.yml down -v` → `up -d --wait` → `bun run migration:up` → `bun run test:schema` → `bun run test:unit` → `bun run test:integration` → `bun run test:concurrency` (C1–C8) → `bun run typecheck` → `bun run typecheck:tests` → `bun run check:domain-purity`. Todos verdes; roadmap G5.1–G5.3 `[x]`.

## Próximo: G6 (não autorizado ainda)
Observabilidade: logs pino, métricas de `design/03` em `/metrics` (ligar os ganchos do G4), reconciliação.
