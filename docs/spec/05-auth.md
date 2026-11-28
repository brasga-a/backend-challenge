# Spec 05 — Autenticação (Keycloak)

## Infra

- Container `quay.io/keycloak/keycloak:26.x` (tag de patch fixa), `start-dev --import-realm`, `KC_HEALTH_ENABLED=true`. Healthcheck em `/health/ready` na **porta de gerenciamento `9000`** (não na 8080), pelo shell da imagem (sem `curl`), `start_period: 60s` (ADR-006 R1).
- `KC_HOSTNAME` fixo para o `iss` não depender de onde o token foi emitido: dev `http://localhost:8080`, testes `http://localhost:18080` (ADR-008). A app separa `AUTH_ISSUER_URL` (issuer esperado) de `AUTH_JWKS_URL` (de onde busca as chaves) (ADR-006 R2).
- No `docker-compose.test.yml` o Keycloak fica no profile `auth`: até o G5 os testes rodam sem ele; a partir do G5, `docker compose -f docker-compose.test.yml --profile auth up -d --wait`.
- `infra/keycloak/realm.json` versionado, realm `wagering`:
  - realm roles: `provider`, `operator`;
  - client `provider-a` e `provider-b`: confidential, `serviceAccountsEnabled=true`, `standardFlowEnabled=false`, role `provider`, mapper *hardcoded claim* `provider_id` = id do client, audience mapper `wagering-api`;
  - client `operator-cli`: idem, role `operator`;
  - secrets fixos **de desenvolvimento** (documentados no README).

## Aplicação

- Porta `TokenVerifierPort.verify(token): Promise<Principal>`; `Principal = { subject, roles: Set<'provider'|'operator'>, providerId?: string }`.
- `KeycloakTokenVerifier`: `jose.createRemoteJWKSet(<issuer>/protocol/openid-connect/certs)` + `jwtVerify` com `issuer`, `audience = wagering-api`, `algorithms: ['RS256']`.
- `AuthGuard` global + decorator `@Roles(...)` + `@Public()` para health/metrics.
- `ProviderOwnershipGuard` em `POST /wagering/transactions` e na rota `/providers/:providerId/...`: `principal.providerId === body.providerId | params.providerId` ou `operator` (só leitura). Fail-closed: papel `provider` sem `provider_id` string não vazia → 403.
- `GET /wagering/transactions/:id`: a consulta filtra por `provider_id = principal.providerId` para o papel `provider`; sem linha → 404.
- `GET /wallets/:id` e `/ledger`: só `operator` (ADR-006, política de leitura).
- Env `AUTH_ISSUER_URL`, `AUTH_AUDIENCE`. Sem variável de "desligar auth" em produção; testes de integração pegam token real do Keycloak (helper `getToken('provider-a')`).

## Fora de escopo

TLS, rotação de secrets, usuários humanos/login interativo, multi-tenant.
