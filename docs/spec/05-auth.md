# Spec 05 — Autenticação (Keycloak)

## Infra

- Container `quay.io/keycloak/keycloak:26.x` (tag de patch fixa), `start-dev --import-realm`, `KC_HEALTH_ENABLED=true`. Healthcheck em `/health/ready` na **porta de gerenciamento `9000`** (não na 8080), pelo shell da imagem (sem `curl`), `start_period: 60s` (ADR-006 R1).
- `KC_HOSTNAME` fixo para o `iss` não depender de onde o token foi emitido: dev `http://localhost:8080`, testes `http://localhost:18080` (ADR-008). A app separa `AUTH_ISSUER_URL` (issuer esperado) de `AUTH_JWKS_URL` (de onde busca as chaves) (ADR-006 R2).
- No `docker-compose.test.yml` o Keycloak ficou no profile `auth` até o G5. A partir do G5 ele sobe sempre: `docker compose -f docker-compose.test.yml up -d --wait` (plano do G5, D3).
- `infra/keycloak/realm.json` versionado, realm `wagering`:
  - realm roles: `provider`, `operator`;
  - client `provider-a` e `provider-b`: confidential, `serviceAccountsEnabled=true`, `standardFlowEnabled=false`, role `provider`, mapper *hardcoded claim* `provider_id` = id do client, audience mapper `wagering-api`;
  - client `operator-cli`: idem, role `operator`;
  - secrets fixos **de desenvolvimento** (documentados no README).

## Aplicação

- Porta `TokenVerifierPort.verify(token): Promise<Principal>`; `Principal = { subject, roles: Set<'provider'|'operator'>, providerId?: string }`.
- `KeycloakTokenVerifier`: `jose.createRemoteJWKSet(<issuer>/protocol/openid-connect/certs)` + `jwtVerify` com `issuer`, `audience = wagering-api`, `algorithms: ['RS256']`.
- `AuthGuard` global + decorator `@Roles(...)` + `@Public()` para health/metrics.
- Ownership em `POST /wagering/transactions`: só o papel `provider`, com `principal.providerId === body.providerId`, conferido **depois** da validação do corpo (401 → 403 de papel → 400 → 403 de dono; plano do G5, D5). Fail-closed: papel `provider` sem `provider_id` string não vazia → 403.
- `GET /providers/:providerId/...`: `operator`, ou `provider` com `params.providerId` igual ao do token; de outro provider → **404**, como a ADR-006 (plano do G5, D4).
- Erros: 401 `UNAUTHENTICATED` com `WWW-Authenticate: Bearer`; 403 `FORBIDDEN`; JWKS inacessível → 503 `TRANSIENT_UNAVAILABLE` + `Retry-After` (plano do G5, D1 e D2). Rota sem `@Roles` nem `@Public` → 403.
- `GET /wagering/transactions/:id`: a consulta filtra por `provider_id = principal.providerId` para o papel `provider`; sem linha → 404.
- `GET /wallets/:id` e `/ledger`: só `operator` (ADR-006, política de leitura).
- Env `AUTH_ISSUER_URL`, `AUTH_JWKS_URL`, `AUTH_AUDIENCE` (padrão `wagering-api`). Sem variável de "desligar auth" em produção; testes de integração pegam token real do Keycloak (helper `getToken('provider-a')`).

## Fora de escopo

TLS, rotação de secrets, usuários humanos/login interativo, multi-tenant.
