# ADR-006: Keycloak com client credentials

## Status
Accepted

## Context
FACT README §2: auth não vale pontos; se implementada, integrar IdP externo, sem tabela própria de usuários/hash; sugestões Keycloak/Zitadel que sobem em Docker Compose. Health aberto; fila é canal interno confiável, mas `providerId` segue validado.

## Decision
Keycloak no Compose com realm importado (`infra/keycloak/realm.json`). Chamadores são **máquinas**: um client por provedor (`provider-a`, `provider-b`) via OAuth2 `client_credentials`, role `provider` e claim `provider_id`; client `operator-cli` com role `operator`. API valida JWT localmente por JWKS (`jose`) atrás da porta `TokenVerifierPort`. `token.provider_id` deve igualar `body.providerId`; guard fail-closed (papel `provider` sem `provider_id` → 403).

**Política de leitura (D8, promove R5):** `GET /wagering/transactions/:id` e `GET /providers/:providerId/...` devolvem ao papel `provider` só transações com `provider_id` igual ao do token; de outro provider → **404** (não confirma existência). `GET /wallets/:id` e `GET /wallets/:id/ledger` são **só `operator`**. A fila fica fora desta ADR (canal interno confiável, ADR-011).

**Dono da wallet (G8; decisão do arquiteto em 2026-11-28 23:24 e 23:27 BRT; revisão A M6).** A wallet nasce sem dono (`POST /wallets` do enunciado não muda). O **primeiro provider que operar** a wallet (qualquer `POST /wagering/transactions` ou mensagem da fila, mesmo rejeitada) vira o dono, gravado em `wallets.owner_provider_id` sob o `FOR UPDATE` e na mesma transação da operação. Outro provider recebe a mesma resposta de wallet inexistente (`WALLET_NOT_FOUND`, 422 pela API; ack + log pela fila; nada persiste, a key não é reservada), como a leitura devolve 404: não confirma que a wallet existe. O dono não muda depois de definido (trigger `trg_wallet_owner_immutable`, migration 0003) e não conta como mudança de `version`. Backfill da 0003: o provider da primeira operação não interna de cada wallet.

## Alternatives considered
- **Better-Auth** — biblioteca que guarda usuários/senhas no próprio banco; contraria §2.
- **Clerk** — IdP externo, mas SaaS: não sobe no Compose, avaliador precisa de conta/chaves, testes dependem de internet, M2M cobrado por criação de token.
- **Não implementar (AuthGuard no-op)** — aceito pelo enunciado; descartado para demonstrar integração OIDC e autorização por domínio.

## Consequences
`docker compose up` entrega auth funcionando; testes obtêm tokens reais.

## Risk

**R1. Boot lento e healthcheck mal apontado.** O Keycloak leva ~20 s e ~500 MB para subir. No Keycloak 26, `/health/ready` é servido na porta de gerenciamento `9000`, não na `8080`, e a imagem não traz `curl`/`wget`. Um healthcheck copiado de versões antigas nunca fica verde (ou fica verde cedo demais, antes do import do realm), e a `app` sobe recebendo 401/erro de JWKS.

*Nível*: baixo

*Suggest*: healthcheck na porta `9000` usando o próprio shell da imagem (ex.: `exec 3<>/dev/tcp/localhost/9000` + `GET /health/ready`), `start_period` ~60 s e `depends_on: condition: service_healthy` na `app` e no runner de integração. Nos testes, subir o Keycloak uma vez por execução (`docker compose -f docker-compose.test.yml up -d --wait`) e reutilizar tokens via cache no helper `getToken()` até perto do `exp`.

**R2. `iss` diferente entre host e rede do Compose.** O token traz como `iss` a URL pela qual foi emitido. Um token pedido do host (`http://localhost:8080/realms/wagering`) chega à `app`, que espera `http://keycloak:8080/realms/wagering`, e é rejeitado com 401; o inverso acontece nos testes rodando fora do Compose.

*Nível*: moderado

*Suggest*: fixar `KC_HOSTNAME` (ex.: `http://localhost:8080`) para que o `iss` seja sempre o mesmo, e separar na app o issuer esperado (`AUTH_ISSUER_URL`) da URL de busca das chaves (`AUTH_JWKS_URL=http://keycloak:8080/realms/wagering/protocol/openid-connect/certs`). Teste de integração cobrindo token emitido pelo host e validado pela app em container.

**R3. Indisponibilidade do JWKS vira 401 não retentável.** `createRemoteJWKSet` busca as chaves no primeiro request e quando aparece um `kid` desconhecido. Se o Keycloak estiver fora ou lento nesse momento, `jose` lança `JWKSTimeout`/erro de rede; tratado como "token inválido", o provider recebe 401 com `retryable:false` e descarta uma aposta legítima. Tokens com `kid` aleatório também forçam refetches.

*Nível*: moderado

*Suggest*: mapear erros de obtenção do JWKS (`JWKSTimeout`, falha de rede, 5xx) para **503 `TRANSIENT_UNAVAILABLE` + `Retry-After`**, reservando 401 para falha de assinatura/claims. Configurar `timeoutDuration`, `cooldownDuration` (limita refetch por `kid` desconhecido) e `cacheMaxAge`; aquecer o JWKS no boot. Métrica `auth_jwks_fetch_failures_total`. Manter `/health/ready` sem depender do Keycloak, para a instância não sair do ar quando só o IdP oscila.

**R4. Claim `provider_id` ausente ou mal configurada passa pela autorização.** O mapper *hardcoded claim* é configurado à mão por client. Um client novo sem o mapper (ou com o mapper do vizinho copiado) gera token sem `provider_id` ou com o valor errado. Se o guard comparar `undefined` de forma frouxa ou aceitar o papel `provider` sem a claim, a checagem de dono falha aberta.

*Nível*: grave

*Suggest*: guard **fail-closed**: papel `provider` sem `provider_id` string não vazia → 403, comparação estrita. Validar `realm.json` num script de CI (todo client com role `provider` tem mapper `provider_id` igual ao `clientId` e audience `wagering-api`). Considerar derivar o provider de `azp`/`client_id`, que o Keycloak preenche sozinho, eliminando o mapper manual.

**R5. Leitura cruzada entre providers (BOLA/IDOR).** `GET /wallets/...` e `GET /wagering/transactions/:id` aceitam qualquer `provider`. Com o id em mãos, `provider-a` lê transações, `failureCode` e saldos gerados por `provider-b`, embora a escrita esteja isolada.

*Nível*: grave

*Suggest*: para o papel `provider`, filtrar por dono: transação só é devolvida se `tx.provider_id === principal.providerId`, senão **404** (não 403, para não confirmar existência). Restringir `GET /wallets/...` a `operator`, ou expor ao provider só a visão derivada das próprias transações. Incluir na Evidence o teste "provider-a recebe 404 em transação de provider-b".

**R6. A fila é uma porta de entrada sem autenticação.** O consumer aceita qualquer `providerId` no corpo da mensagem; quem tiver permissão de `SendMessage` em `wager-transactions.fifo` se passa por qualquer provider, contornando toda a ADR. "Canal interno confiável" é uma premissa, não um controle.

*Nível*: baixo neste escopo — o README §2 declara a fila canal interno confiável e auth fora da avaliação. **Decisão (D10): limitação documentada** (ADR-011); as sugestões abaixo ficam como evolução.

*Suggest*: documentar a fronteira de confiança explicitamente e, fora do ambiente local, restringir `SendMessage` por IAM (ou fila por provider, com o `providerId` derivado da fila e não do corpo). No mínimo, validar `providerId` contra uma allowlist de providers conhecidos e rejeitar para a DLQ o que não bater. Como evolução, exigir um JWS curto em atributo da mensagem verificado pelo mesmo `TokenVerifierPort`.

**R7. Secrets de desenvolvimento vazam para outro ambiente.** Secrets fixos no `realm.json` versionado e no README, mais `start-dev` sem TLS, podem acabar num ambiente compartilhado por cópia do Compose.

*Nível*: moderado

*Suggest*: usar placeholders `${PROVIDER_A_SECRET}` no `realm.json` (o import do Keycloak substitui variáveis de ambiente) com defaults só no `.env` de dev. A app recusa subir quando `NODE_ENV=production` e `AUTH_ISSUER_URL` é `http://` ou o secret é o default conhecido.

**R8. Token revogado continua válido até expirar.** A validação local por JWKS não consulta o IdP: desabilitar um client ou trocar seu secret não invalida tokens já emitidos.

*Nível*: baixo

*Suggest*: `access.token.lifespan` curto para os clients M2M (ex.: 5 min), `clockTolerance` pequeno (≤ 30 s) no `jwtVerify` e exigir `exp`. Documentar que revogação imediata exigiria introspecção (`/token/introspect`) atrás da mesma porta, aceitando o custo de um round-trip por request.

## Revisit conditions
Usuários humanos (backoffice) entrarem em escopo → Authorization Code + PKCE no mesmo realm.

## Evidence
Integração: 401 sem token, 403 com `provider_id` divergente, 403 provider em endpoint de operator, 200/201 com papel correto.

## Confidence
Alta.
