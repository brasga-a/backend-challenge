# Spec 05 — Autenticação (Keycloak)

## Infra

- Container `quay.io/keycloak/keycloak:26.x`, `start-dev --import-realm`, healthcheck em `/health/ready` (`KC_HEALTH_ENABLED=true`).
- `infra/keycloak/realm.json` versionado, realm `wagering`:
  - realm roles: `provider`, `operator`;
  - client `provider-a` e `provider-b`: confidential, `serviceAccountsEnabled=true`, `standardFlowEnabled=false`, role `provider`, mapper *hardcoded claim* `provider_id` = id do client, audience mapper `wagering-api`;
  - client `operator-cli`: idem, role `operator`;
  - secrets fixos **de desenvolvimento** (documentados no README).

## Aplicação

- Porta `TokenVerifierPort.verify(token): Promise<Principal>`; `Principal = { subject, roles: Set<'provider'|'operator'>, providerId?: string }`.
- `KeycloakTokenVerifier`: `jose.createRemoteJWKSet(<issuer>/protocol/openid-connect/certs)` + `jwtVerify` com `issuer`, `audience = wagering-api`, `algorithms: ['RS256']`.
- `AuthGuard` global + decorator `@Roles(...)` + `@Public()` para health/metrics.
- `ProviderOwnershipGuard` em `POST /wagering/transactions` e na rota `/providers/:providerId/...`: `principal.providerId === body.providerId | params.providerId` ou `operator` (só leitura).
- Env `AUTH_ISSUER_URL`, `AUTH_AUDIENCE`. Sem variável de "desligar auth" em produção; testes de integração pegam token real do Keycloak (helper `getToken('provider-a')`).

## Fora de escopo

TLS, rotação de secrets, usuários humanos/login interativo, multi-tenant.
