# Evidência do G5 (auth com Keycloak)

> 2026-11-28, Claude, branch `g5-auth`. Plano aprovado: [`docs/plans/2026-11-28-plano-g5.md`](../plans/2026-11-28-plano-g5.md) (D1–D12). Escopo: `handoff.md` § G5.

## Execução do zero (critério de saída)

Rodado no container da nuvem (Bun 1.4.4, Docker), a partir de 17:45 UTC (14:45 BRT):

| Comando | Resultado |
|---|---|
| `docker compose -f docker-compose.test.yml down -v` | volumes e rede removidos |
| `docker compose -f docker-compose.test.yml up -d --wait` | postgres, localstack e **keycloak** `Healthy` (sem `--profile`, D3) |
| `bun run migration:up` | 0001 + 0002 executadas, nenhuma pendente |
| `bun run test:schema` | `SCHEMA CHECK: ALL PASSED` |
| `bun run test:unit` | **382 pass**, 0 fail (24 arquivos; eram 341 no G4) |
| `bun run test:integration` | **121 pass**, 0 fail (22 arquivos, 143 s; eram 75 no G4) |
| `bun run test:concurrency` | **9 pass**, 0 fail (C1–C8, 33 s) |
| `bun run typecheck` / `typecheck:tests` | OK |
| `bun run check:domain-purity` | OK (17 arquivos) |

Toda a suíte do G3/G4 roda agora com **tokens reais** do Keycloak (helpers de `test/support/http.ts`, D10), sem nenhuma asserção alterada. `src/**/domain/**`, `src/shared/**` e os arquivos antigos de `test/unit/` estão intocados (`git diff --name-only 674d3bd -- src/shared src/modules/*/domain test/unit` lista só os 5 arquivos novos).

## O que cada teste novo prova

| Arquivo | Prova |
|---|---|
| `test/unit/realm-config.test.ts` | `realm.json`: todo client com papel `provider` tem `provider_id` = `clientId`, audience `wagering-api`, só client credentials, token de 300 s; operator sem `provider_id` (D6, D7) |
| `test/unit/principal.test.ts` | claims → principal fail-closed (`provider_id` vazio/número/lista não vale); ownership e escopo de leitura |
| `test/unit/auth-guard.test.ts` | `@Public` não chama o verificador; header ausente, `Basic`, `Bearer` vazio → 401; papel errado e rota sem decorator → 403 |
| `test/unit/error-envelope-auth.test.ts` | 401 `UNAUTHENTICATED`, 403 `FORBIDDEN`, JWKS fora → 503 retryable (D1, D2) |
| `test/unit/env-schema-g5.test.ts` | issuer e JWKS obrigatórios; audience padrão (D11) |
| `test/integration/keycloak-realm.test.ts` | tokens do Keycloak importado: `iss`, `aud`, papel, `provider_id`, `azp`, vida de 300 s; secret errado e password grant recusados |
| `test/integration/token-verifier.test.ts` | `jose` real: assinatura adulterada, `provider_id` forjado, `kid` desconhecido, expirado (fora e dentro dos 30 s), `aud`/`iss` errados, sem `sub`, HS256 → 401; JWKS 500 ou porta fechada → 503 |
| `test/integration/auth.test.ts` | matriz da ADR-006 com a app real (abaixo) |

### Matriz de autorização (`auth.test.ts`, 24 casos)

| Caso | Esperado | Resultado |
|---|---|---|
| 6 rotas de negócio sem `Authorization` | 401 `UNAUTHENTICATED` + `WWW-Authenticate: Bearer` | ✅ |
| `Basic`, assinatura adulterada, token de outro emissor | 401 | ✅ |
| health sem token | 200 | ✅ |
| `provider-a` em `POST /wallets`, `GET /wallets/:id`, `/ledger` | 403 `FORBIDDEN` | ✅ |
| `operator` em `POST /wagering/transactions` | 403, nada gravado | ✅ |
| `provider-a` com `providerId = provider-b` | 403, nenhuma tx, saldo intacto | ✅ |
| corpo inválido de provider | 400 antes do ownership (D5) | ✅ |
| corpo inválido sem token | 401 | ✅ |
| `provider-b` como ele mesmo | 201, replay 200 | ✅ |
| `provider-a` lê a própria tx pelas duas rotas; operator lê tudo | 200 | ✅ |
| `provider-b` lê tx do `provider-a` (por id e por `/providers/provider-a/...`) | 404 `NOT_FOUND`, igual ao de inexistente (D4) | ✅ |
| instância com JWKS inacessível, token válido | 503 `TRANSIENT_UNAVAILABLE`, `Retry-After: 1`; health 200 | ✅ |
| saída da app | nenhum token; log `auth.forbidden` presente (D12) | ✅ |

Todos os testes que criam wallet terminam em `assertLedgerConsistent`.

## Observações para o arquiteto

1. **Env da auth num schema próprio** (`src/config/auth-env.schema.ts`), não no `envSchema`. O D11 pedia as variáveis obrigatórias; colocá-las no `envSchema` quebraria `test/unit/env-schema-g4.test.ts`, que o handoff não deixa tocar. O efeito é o mesmo: o boot recusa env de auth ausente.
2. **Filtro de leitura na `TransactionQueries`**, não no SQL: busca pelo id e compara o `providerId` antes de responder; com `/providers/:outro/...` nem consulta o banco. Resposta idêntica ao 404 de inexistente.
3. **D12**: não existe logger de request na app (o pino com `redact` é do G6), então não há onde o header vazar hoje. O teste confere a saída inteira da app.
4. **Demonstração manual no compose de dev** (3 instâncias + `curl` com token) fica para o README do G7.
