# ADR-006: Keycloak com client credentials

## Status
Accepted

## Context
FACT README §2: auth não vale pontos; se implementada, integrar IdP externo, sem tabela própria de usuários/hash; sugestões Keycloak/Zitadel que sobem em Docker Compose. Health aberto; fila é canal interno confiável, mas `providerId` segue validado.

## Decision
Keycloak no Compose com realm importado (`infra/keycloak/realm.json`). Chamadores são **máquinas**: um client por provedor (`provider-a`, `provider-b`) via OAuth2 `client_credentials`, role `provider` e claim `provider_id`; client `operator-cli` com role `operator`. API valida JWT localmente por JWKS (`jose`) atrás da porta `TokenVerifierPort`. `token.provider_id` deve igualar `body.providerId`.

## Alternatives considered
- **Better-Auth** — biblioteca que guarda usuários/senhas no próprio banco; contraria §2.
- **Clerk** — IdP externo, mas SaaS: não sobe no Compose, avaliador precisa de conta/chaves, testes dependem de internet, M2M cobrado por criação de token.
- **Não implementar (AuthGuard no-op)** — aceito pelo enunciado; descartado para demonstrar integração OIDC e autorização por domínio.

## Consequences
`docker compose up` entrega auth funcionando; testes obtêm tokens reais.

## Risks
Boot do Keycloak ~20 s e ~500 MB → healthcheck e `depends_on: condition: service_healthy`.

## Revisit conditions
Usuários humanos (backoffice) entrarem em escopo → Authorization Code + PKCE no mesmo realm.

## Evidence
Integração: 401 sem token, 403 com `provider_id` divergente, 403 provider em endpoint de operator, 200/201 com papel correto.

## Confidence
Alta.
