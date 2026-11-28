# Plano de correção da documentação

- **Autor:** Claude · **Data:** 2026-11-28 05:55 BRT
- **Entrada:** triagem R01–R17 em [`../gates/roadmap.md`](../gates/roadmap.md) (todos procedem), divergências extras levantadas na mesma manhã (marcadas **N**), `MEMORY.md` → "Estado atual".
- **Regra de julgamento (do arquiteto):** ADR Accepted é a fonte da verdade; o `README.md` (enunciado) é quem diz se a ADR está correta. ADR que contraria o README → a ADR muda.
- **Status:** decisões D1–D12 **aprovadas pelo arquiteto** em 2026-11-28 05:55 BRT (todas conforme a recomendação). **F0 aplicado** (incluindo `handoff.md`, com autorização do arquiteto). **F1 aplicado** (2026-11-28 06:15 BRT). **F2 aplicado** (2026-11-28 06:30 BRT). **F3.1–F3.5 aplicados** (06:25 BRT); F3.6 (README do projeto) no G7.

## Ordem e timebox

| Fase | Quando | Destrava | Esforço |
|---|---|---|---|
| F0 ✅ | aplicado 2026-11-28 | G1 | ~30 min |
| F1 ✅ | aplicado 2026-11-28 | G3 | ~1 h 15 |
| F2 ✅ | aplicado 2026-11-28 | G4 | ~45 min |
| F3 | no G7 | entrega | ~30 min |

Cada fase = um commit de docs (`docs: correção F<n> …`) com entrada no Log do `MEMORY.md` e `[x]` no roadmap. Commitar só com o ok do arquiteto.

---

## Decisões (aprovadas em 2026-11-28 conforme a recomendação)

| # | Pergunta | Recomendação | Por quê (README) |
|---|---|---|---|
| D1 | Escrever a regra "README valida ADR" na ordem de autoridade? | **Sim** | é a regra do projeto; hoje o texto deixa ADR vencer o enunciado |
| D2 | externalId igual + key diferente (R03) | **409 `IDEMPOTENCY_CONFLICT`**; buscar as duas chaves separadamente; duas linhas distintas → 409; só key casa → compara hash | §9: key é a fonte da verdade; a rota por externalId implica unicidade por provider |
| D3 | Resposta por estado (R04) | PROCESSED 201 / replay 200 · REJECTED 422 também no replay (`idempotentReplay:true`) · PENDING_REFERENCE 202 · replay devolve o **estado persistido atual** · FAILED 500 `retryable:false` · `WALLET_NOT_FOUND` 422 sem reservar a key | §9 exige distinguir as 5 situações de forma consistente |
| D4 | Moeda do saldo no replay de `CURRENCY_MISMATCH` (R05) | coluna `result_balance_currency char(3)` na migration 0002 (que já existe por R07) | §7 regra 7: resultado original, incluindo o saldo |
| D5 | CHECK de reversão resolvida (R07) | **Sim**, `ck_tx_reversal_resolved` na 0002 | §5.9: garantia no schema |
| D6 | Fast path de replay sem lock (ADR-001 R4, ADR-004 R7) | **Não agora**; manter a Decision da ADR-001; reavaliar após `test:load` | simplicidade de prova; §8 não exige |
| D7 | `WALLET_NOT_FOUND` vindo do SQS: ack ou DLQ (ADR-004 R6) | **ack + log warn + métrica** `wallet_not_found_total` | §10: erro de negócio é terminal com ack |
| D8 | Leitura por provider (R14 / ADR-006 R5) | GET de transação: só o dono (404 para outro provider); wallet e ledger: só `operator` | auth não pontua (§2); regra mínima e segura |
| D9 | `REFERENCE_ALREADY_SETTLED` (ADR-007 R1) | **Não adotar**; registrar como limitação | regra nova que o §7 não pede |
| D10 | Fila sem auth "grave" (ADR-006 R6, ADR-004 R10) | rebaixar para **limitação documentada** | §2: fila é canal interno confiável |
| D11 | Riscos/Suggest nas ADRs | uma regra no `AGENTS.md`: "Risk/Suggest não é decisão até ser promovido à Decision"; promover só o que este plano lista | evita agente implementar sugestão |
| D12 | ADRs faltantes (N) | criar ADR-009, 010 e 011 (abaixo), extraindo o texto que já existe no ARCHITECTURE | §7.1, §7.2, §9, §10 pedem "defina e justifique" |

---

## F0 — antes do G1

| # | Arquivo | Mudança | Origem |
|---|---|---|---|
| F0.1 | `AGENTS.md`, `docs/README.md` | Ordem de autoridade: acrescentar "Uma ADR vale enquanto não contrariar o README; se contrariar, corrige-se a ADR". Acrescentar a regra de D11 | N, D1, D11 |
| F0.2 | `docs/gates/handoff.md` **(arquiteto)** | Remover `app` do compose de testes; Keycloak no profile `auth` até o G5; `test:schema` roda **só** contra `wagering_test:55432` do `docker-compose.test.yml` | R01, N |
| F0.3 | `docs/gates/handoff.md` + roadmap G1 passos 8–9 | Uma sequência única de evidência: `docker compose -f docker-compose.test.yml up -d --wait` → `migration:up` → `test:schema` → `migration:down` → `migration:up`; depois, no compose de dev, `/health/live` 200, `/health/ready` 200, derrubar PG → 503 → 200, idem LocalStack. Dizer que `psql` roda via `docker compose exec postgres` (sem dependência no host) | R02 |
| F0.4 | `AGENTS.md` (Comandos), `docs/gates/README.md` G7, roadmap G7.5 | Trocar `docker compose …` por `docker compose -f docker-compose.test.yml …` nos comandos de teste; manter o de dev só para `up` manual | N |
| F0.5 | `docs/spec/05-auth.md` | Healthcheck na porta `9000`, `KC_HOSTNAME`, issuer × JWKS URL separados; testes de auth só com `--profile auth` | N (ADR-006 R1/R2, ADR-008) |
| F0.6 | `docs/design/02-messaging.md` (Infra local) | Tags fixas de patch (`postgres:16.x-alpine`, LocalStack e Keycloak fixos) | N (ADR-008 R6) |
| F0.7 | `MEMORY.md` | Log + "Estado atual"; anotar que a revisão chama a ADR-008 de "Proposed" (hoje Accepted) — não editar a revisão | N |

**Verificação:** `grep -rn "docker compose" AGENTS.md docs/gates docs/design/04-testing.md` não mostra comando de teste sem `-f docker-compose.test.yml`.

---

## F1 — antes do G3

| # | Arquivo | Mudança | Origem |
|---|---|---|---|
| F1.1 | `ADR-004` Decision | Incorporar D2 (quatro casos), D3 (replay = estado persistido atual) e D7; inbox compara `payload_hash` **e** key (R1/R09); retry de `23505` só para `uq_tx_provider_key`/`uq_tx_provider_external`, uma vez, fora do `transactional`, em fork novo; corrigir a Consequence | R03, R08-ADR, R09, ADR-004 R1–R3/R6/R8 |
| F1.2 | `ADR-001` Decision | Explicitar que **inbox e consulta de idempotência ocorrem depois** do lock; registrar D6 (sem fast path); corrigir R2 (a métrica `wallet_lock_wait_seconds` já existe no design/03) | N |
| F1.3 | `ADR-002` Decision | Trocar "custom Type" por: `*_amount` como `string` + `columnType numeric(20,2)`, `Money.fromStored` no `toDomain`, `toJSON().amount` no `toRow`; promover R2 (lock com `refresh`/SQL explícito), R3 (sem `version: true`), R4 (EntitySchema sobre tipos de linha), R9 (sem SchemaGenerator) | R08, N |
| F1.4 | `ARCHITECTURE.md` §4, `spec/01-domain.md` | `Money.from()`/`Money.fromMinor` → `Money.fromStored(amount, currency)` | R08, N |
| F1.5 | `design/01-use-cases.md` | Reescrever o algoritmo nesta ordem: lock da wallet → inbox (compara hash+key) → idempotência (D2) → `settleWager()` → INSERT tx → INSERT ledger → UPDATE wallet `WHERE version` → outbox → inbox `processed_at`. Tratamento de `uq_tx_single_reversal` → reexecuta e cai em `ALREADY_REVERSED` (ADR-007 R2). `OPENING` emite `WagerTransactionProcessed` **e** `WalletBalanceChanged`. FAILED conforme ADR-010. Reconciliação com `COALESCE(SUM(...),0)::numeric(38,2)` (ADR-003 R3). Corrigir o título "Spec 03" | R06, R03, R09, N, R17 |
| F1.6 | `ARCHITECTURE.md` §12, `spec/03-api.md` | Tabela única de D3 (status, corpo, `failureCode`, `retryable`, `balance`, `idempotentReplay`) por estado e por erro sem transação | R04 |
| F1.7 | `spec/02-database.md`, `invariantes` INV-S02 | Nome real `ck_tx_failure_code`; `ck_tx_opening_internal` bidirecional; descrever a migration 0002 (D4 `result_balance_currency`, D5 `ck_tx_reversal_resolved`) + casos em `test/schema/schema-check.sql` | R05, R07, R17 |
| F1.8 | **Nova ADR-010** "Contrato de erros" | Taxonomia de `failureCode` (ARCH §8.1), mapeamento HTTP (D3), semântica de `FAILED` (README §6.3: erro permanente de infra, auditável; gravado numa transação nova após rollback, só para `INTERNAL_INVARIANT_VIOLATION`) | N, D12 |
| F1.9 | `design/04-testing.md`, `invariantes` INV-F09/INV-C02 | Helper aceita wallet aberta com 0 (1º lançamento v2) e wallet vazia; C3 segura a wallet A e prova que B termina; INV-F09 com REFUND ∥ ROLLBACK paralelos | R15, ADR-007 R7 |
| F1.10 | `ADR-007`, `ARCHITECTURE` §8 | Registrar D9 (sem `REFERENCE_ALREADY_SETTLED`, vira limitação) e a interpretação na lista do README do projeto (R5) | N |

**Verificação:** `grep -rn "fromMinor\|Money.from()\|ck_tx_rejected_has_code" docs ARCHITECTURE.md` vazio; o pseudocódigo do design/01 bate passo a passo com a Decision da ADR-001/004.

---

## F2 — antes do G4

| # | Arquivo | Mudança | Origem |
|---|---|---|---|
| F2.1 | **Nova ADR-011** "Consumer SQS" | Classificação negócio/transitório/permanente com tabela de destino (estado persistido, inbox, ack, retry, DLQ), `DeleteMessage` só após confirmação do envio à DLQ, `maxReceiveCount=5`, SIGTERM (20 s + visibilidade 0), D7, D10 | R10, N, D12 |
| F2.2 | **Nova ADR-009** "Referências pendentes" | Backoff `min(2^n s, 5 min)`, 12 tentativas ou TTL 1 h, lease com revalidação sob lock (R12), `WAIT_REFERENCE` via `settleWager()` | N, R12, D12 |
| F2.3 | `ADR-005` Decision + `design/02` | `published_at` por entrada confirmada do `SendMessageBatch`; lote de 10 por transação, `maxAttempts=1`, `statement_timeout` próprio; Evidence ganha "duplicata segura" (§11 passo 5) e sucesso parcial. Limite de tentativas: registrar como limitação (sem coluna nova) | R11, N |
| F2.4 | `spec/04-messaging.md` | Schemas v1 iguais à serialização do código G2 (`referenceTransactionId: null`, `playerId/roundId/gameId`, `walletId/kind` no pending), com exemplos JSON | R13 |
| F2.5 | `ARCHITECTURE.md` §9, §10, §14 | Apontar para ADR-009/011; lista de métricas igual à do design/03 | N |
| F2.6 | `ARCHITECTURE` §11, `spec/03`, `spec/05` | Política de leitura D8 | R14 |
| F2.7 | `ADR-006` R6, `ADR-004` R10 | Rebaixar para limitação (D10) | N |

---

## F3 — no G7 (editorial)

| # | Arquivo | Mudança | Origem |
|---|---|---|---|
| F3.1 | `validation-checklist.md` | "key+payload diferente = conflito"; carga como diferencial opcional; linhas para ADR-009/010/011 | R16 |
| F3.2 | `docs/gates/README.md` | Checkboxes de G0/G2 conforme o handoff; estado só no handoff | R16 |
| F3.3 | `invariantes` INV-F10 | `§7.2` → `§7, regra 2` | R17 |
| F3.4 | `docs/adrs/README.md` | Template com `## Risk` (como as ADRs usam); índice com 009–011; numerar R1… na ADR-005 | N |
| F3.5 | `ADR-008` Context | Atribuir "filas com sufixo e banco migrado uma vez" ao design/04, não ao ARCHITECTURE §15 | N |
| F3.6 | `README.md` do projeto | Seção de setup + "Interpretações adotadas" (ADR-007, escala estrita, D2, D7, D9) sem apagar o enunciado | R16, ADR-007 R5 |

---

## Fora deste plano
- Itens de código (R12 no worker, fault injection, migration 0002 em si) entram nos passos do roadmap do gate correspondente depois que os docs estiverem corrigidos.
- `docs/reviews/2026-11-28-revisao-documentacao.md` não é editado (histórico).
