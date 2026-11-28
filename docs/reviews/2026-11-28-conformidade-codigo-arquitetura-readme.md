# Revisão de conformidade: código × arquitetura × README

> **Data:** 2026-11-28 · **Revisor:** Claude (thread de conformidade, a pedido do braga) · **Base:** `main` em `c620567` (G0–G7 mergeados, PRs #6 e #7).
> **Escopo:** comparar o código de `src/`, `migrations/` e `infra/` com as ADRs 001–013, `ARCHITECTURE.md`, `docs/spec/`, `docs/design/`, `docs/invariantes/` e com o enunciado (`README.md`, parte "Enunciado do desafio (original)").
> **Regra usada:** ADR Accepted é a fonte da verdade; o README (enunciado) valida a ADR. Seções *Risk/Suggest* não são decisão.
> **Nada de código de produção foi alterado.** Esta revisão só registra; toda correção depende do arquiteto (handoff).

---

## 1. Resumo

O código está **conforme no essencial**. Nenhuma das falhas eliminatórias do README §14 aparece: dinheiro é `bigint`/`numeric` e nunca `number`, idempotência só no banco, evento só pelo `OutboxPublisher` depois do commit, ledger append-only por trigger, lock por linha de wallet, e os testes de integração usam PostgreSQL, LocalStack e Keycloak reais.

Nenhuma ADR Accepted contradiz o enunciado. A ADR-007 é **mais estrita** que o README §7 regra 4, mas isso não é contradição (o README proíbe duas reversões do mesmo tipo e a ADR proíbe duas de qualquer tipo).

Encontrei **7 divergências**, por prioridade:

| ID | Prioridade | Tipo | Resumo |
|---|---|---|---|
| D-01 | **Alta** | código × ADR-010 / design/01 | Erro de banco não listado vira `FAILED` terminal, inclusive queda de conexão com `code` (`ECONNRESET`) e deadlock (`40P01`). Deveria ser transitório (503 / retry). |
| D-02 | **Média** | ADR × README (lacuna) | Vários WIN para a mesma BET, e WIN de uma BET já revertida, são aceitos sem estar documentados como interpretação. |
| D-03 | Média | ADR-004 × README §11 | `WALLET_NOT_FOUND` é rejeição de negócio mas não publica `WagerTransactionRejected`. Defensável, mas não está escrito como interpretação. |
| D-04 | Baixa | código × ADR-007 | No worker de pendências, a violação de `uq_tx_single_reversal` não reexecuta na hora nem conta `reversal_unique_violation_total`; resolve só quando o lease vence (30 s). |
| D-05 | Baixa | doc × código | `ARCHITECTURE.md` §2 diz que o lock é `SELECT … FOR UPDATE` explícito "não `LockMode`"; o código usa `LockMode.PESSIMISTIC_WRITE`. |
| D-06 | Governança | ADR Accepted × medição | As condições de revisão da ADR-001 e da ADR-005 dispararam na carga do G7, e as ADR-012/013 seguem *Proposed*. |
| D-07 | Doc | docs desatualizados | `handoff.md`, `MEMORY.md`, guia do README, `spec/02` e `design/01` com texto anterior ao merge do G6/G7 (lista na §5). |

Evidência rodada nesta revisão (na `main` `c620567`): `bun run test:unit` → **431 pass / 0 fail** (33 arquivos); `bun run typecheck` → ok; `bun run check:domain-purity` → ok (17 arquivos). Integração e concorrência **não** foram rodadas aqui (as duas threads de teste e code review cobrem isso); usei a evidência do G7 (`docs/reviews/2026-11-28-evidencia-g7.md`, 582 pass do zero).

---

## 2. Divergências em detalhe

### D-01 (Alta) — erro de banco desconhecido vira `FAILED` em vez de transitório

**Onde:** [`src/application/persistence-error.ts:37`](../../src/application/persistence-error.ts) (o `return { type: 'INVARIANT' }` final) junto com [`src/database/transaction-runner.ts:27`](../../src/database/transaction-runner.ts) (`normalizeDatabaseError`).

**O que a arquitetura diz:**
- ADR-010 §3: `FAILED` é usado **só** para `INTERNAL_INVARIANT_VIOLATION` nos casos listados (`23514`, `P0001`, `23505` fora das constraints tratadas, `affectedRows ≠ 1`, inbox com hash igual sem tx).
- `design/01` § Erros de saída: "`55P03`, `57014`, **conexão**, pool → `TransientError` → 503 / retry SQS".
- README §3: "PostgreSQL e SQS podem ficar temporariamente indisponíveis"; §10: transitórios fazem retry com backoff.

**O que o código faz:** o `MikroORM` embrulha **qualquer** erro do driver numa `DriverException` e copia o `code` original. O `normalizeDatabaseError` transforma isso em `DatabaseError(code)`, e o classificador só reconhece como transitório os SQLSTATE da lista ou da classe `08`. Todo o resto cai no `return { type: 'INVARIANT' }` do fim. Conferi com um script (apêndice A) usando as classes reais do repositório:

```
ECONNRESET (socket)        → INVARIANT
ETIMEDOUT (socket)         → INVARIANT
40P01 deadlock             → INVARIANT
40001 serialization        → INVARIANT
22003 numeric overflow     → INVARIANT
25P02 in failed tx         → INVARIANT
sem code                   → TRANSIENT
```

**Por que importa (explicando o efeito):** `INVARIANT` faz o use case gravar a operação como `FAILED` numa transação nova. `FAILED` é **terminal**: todo reenvio com a mesma `Idempotency-Key` recebe replay do mesmo 500 `retryable:false`, para sempre. Pela fila, `FAILED` manda a mensagem para a DLQ. Ou seja, uma queda de rede de um segundo no meio da transação (o socket com `ECONNRESET`, por exemplo quando o PostgreSQL reinicia) pode transformar uma aposta legítima num erro permanente. É o contrário do que a ADR-010 R1 já avisava ("qualquer outro erro é transitório").

O teste unitário [`test/unit/persistence-error.test.ts`](../../test/unit/persistence-error.test.ts) cobre `08006` e "sem SQLSTATE", mas não um `code` de socket nem `40P01`, por isso a suíte não pega.

**Sugestão (não implementada, precisa de handoff):** inverter o padrão: `INVARIANT` só para a lista da ADR-010 (`23514`, `P0001`, `23505` não tratado, `23502`, `23503`, `42501`, `InvariantViolationError`); qualquer outro `code` (inclusive os de socket, que começam com `E`, e a classe `40`) vira `TRANSIENT`. Acrescentar ao teste unitário os casos do apêndice A. O `22003` (estouro de `numeric(20,2)`, ADR-003 R2) é um caso à parte: talvez seja melhor uma rejeição de negócio própria, mas isso é decisão nova (ADR).

### D-02 (Média) — WIN múltiplo e WIN de BET já revertida, sem interpretação documentada

**Onde:** [`src/modules/wagering/domain/wager-policy.ts:88`](../../src/modules/wagering/domain/wager-policy.ts): a checagem `referenceAlreadyReversed` e a de valor só rodam quando a transação **é** uma reversão.

**O que o código aceita** (conferido pelo `decide()` real, apêndice B):

```
WIN após REFUND da BET     → APPLY
2º WIN para a mesma BET    → APPLY
LOSS para BET já com WIN   → NO_BALANCE_EFFECT
```

**O que os documentos dizem:** o README §7 diz que WIN "pode referenciar a BET da mesma rodada" e termina com "Qualquer interpretação adicional adotada deve ser documentada". O README §3 diz que o sistema "não pode duplicar créditos". A ADR-007 R1 e a interpretação 7 do `ARCHITECTURE.md` §8 tratam só do caminho BET → WIN → REFUND. O caminho inverso (BET → REFUND → WIN) e o de dois WINs para a mesma BET não aparecem em nenhuma ADR, spec ou teste (procurei por `WIN` em `docs/`, `ARCHITECTURE.md` e `test/`).

**Por que importa:** com BET 10 → REFUND 10 → WIN 50, o jogador recebe a aposta de volta e também o prêmio. Pode ser o comportamento desejado (jogos com vários prêmios por rodada existem), mas hoje é uma escolha implícita do código, e o avaliador pode ler como crédito duplicado.

**Quem decide:** o arquiteto. Opções: (a) documentar como interpretação (ARCHITECTURE §8 e guia do README) e cobrir com teste; (b) rejeitar WIN/LOSS que referenciam uma BET já revertida, e/ou limitar um resultado por BET, com um `failureCode` novo (ADR-010 exige atualizar a tabela).

### D-03 (Média) — `WALLET_NOT_FOUND` não publica `WagerTransactionRejected`

**Onde:** [`process-wager-transaction.use-case.ts:142`](../../src/modules/wagering/application/process-wager-transaction.use-case.ts) lança `WalletNotFoundError` antes de qualquer escrita; a transação sofre rollback e nada vai para a outbox.

**Tensão:** a ADR-010 classifica `WALLET_NOT_FOUND` como "negócio" e o README §11 pede `WagerTransactionRejected` para "transação rejeitada por regra de negócio". A ADR-004 Decision 7 decidiu não persistir nada (não há wallet para a FK), o que impede o evento.

**Avaliação:** a decisão é defensável (não existe transação para rejeitar, e a key não fica reservada), mas falta escrevê-la como interpretação: hoje o guia do README (interpretação 5) e o `ARCHITECTURE.md` §8 (item 5) falam de "sem persistir" e "sem reservar a key", não de "sem evento". Sugestão: uma frase nos dois lugares. Não é preciso mudar código.

### D-04 (Baixa) — violação de reversão única no worker não segue a ADR-007

**Onde:** [`resolve-pending-reference.use-case.ts:66`](../../src/modules/wagering/application/resolve-pending-reference.use-case.ts).

A ADR-007 decide: violação de `uq_tx_single_reversal` → reexecuta uma vez em fork novo, vira `REJECTED / ALREADY_REVERSED`, log `warn` + `reversal_unique_violation_total`. O fluxo principal faz isso. No worker, o classificador devolve `ALREADY_REVERSED_RETRY`, que não é tratado: o resultado vira `ERROR`, sem a métrica, e a pendência só é decidida quando o lease de 30 s vence e outro ciclo a pega (aí `alreadyReversed = true` e ela vira `ALREADY_REVERSED`).

O dinheiro continua correto (o índice único segura), então a prioridade é baixa. O que se perde é a métrica que denuncia que a checagem de domínio falhou, e 30 s de atraso.

### D-05 (Baixa) — `ARCHITECTURE.md` §2 descreve o lock de outro jeito

`ARCHITECTURE.md` linha 39: "O lock da wallet é `SELECT … FOR UPDATE` explícito (ADR-002), não `LockMode`". O código ([`wallet.repository.ts:15`](../../src/modules/wallet/infrastructure/wallet.repository.ts)) usa `em.findOne(..., { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true })`, que é exatamente o que a ADR-001 Decision cita e uma das duas opções da ADR-002. Pela ordem de autoridade, a ADR vence: o texto do ARCHITECTURE é que precisa mudar. O comportamento está certo (o `SET LOCAL lock_timeout` vale porque roda no mesmo `em` da transação, e o C2/C4 provam o lock).

### D-06 (Governança) — condições de revisão disparadas com ADRs ainda *Proposed*

- ADR-001, *Revisit conditions*: "p99 de lock wait > 100 ms no teste de carga". O cenário hot wallet mediu p99 ≤ 500 ms (`test/load/REPORT.md`).
- ADR-005, *Revisit conditions*: "`outbox_lag_seconds` p95 > 5 s". A carga mediu lag de até 351 s.

As duas viraram propostas (ADR-012 e ADR-013), corretamente sem código. O README §11 continua cumprido (nenhum evento perdido, nenhum antes do commit), então não é falha de requisito. Mas um avaliador que lê as ADRs vê duas Accepted com gatilho disparado e nenhuma decisão. Sugestão: antes da entrega, o arquiteto aceita ou rejeita a ADR-012 e a ADR-013 (mesmo que seja "aceita: manter e documentar").

### D-07 (Doc) — ver §5.

---

## 3. Matriz README (enunciado) → código

Status: ✅ atende · 🟡 parcial · ❌ não atende · ⚠️ diverge (ver §2).

| README | Requisito | Onde está no código | Prova | Status |
|---|---|---|---|---|
| §1/§3 | correto com duplicadas, fora de ordem e simultâneas | lock da wallet + idempotência sob o lock (`process-wager-transaction.use-case.ts`), `PENDING_REFERENCE` + worker | C1, C2, C7, `consumer-inbox` | ✅ |
| §2 | IdP externo, health aberto, `providerId` da fila validado | `modules/auth/` (`AuthGuard` global fail-closed, `KeycloakTokenVerifier` com `jose`), `@Public` em health/metrics; fila valida o domínio | `auth.test.ts`, `token-verifier.test.ts` | ✅ |
| §3 | sem crédito/débito duplicado, sem perder evento, sem saldo negativo | `uq_tx_provider_*`, `uq_ledger_*`, `CHECK balance_amount >= 0`, outbox na mesma transação | C1, C2, C5, C8, `schema-check.sql` | ✅ (ver D-02 para o caso WIN) |
| §3 | PostgreSQL e SQS temporariamente fora | 503 + `Retry-After`; retry por visibilidade no consumer | `health-timeout`, `consumer-errors` | ⚠️ D-01 (alguns erros de conexão viram `FAILED`) |
| §4 | Bun, TS estrito, NestJS, PostgreSQL, SQS LocalStack, Compose, migrations reversíveis | `tsconfig.json`, `docker-compose*.yml`, `migrations/` 0001/0002 com `down()` | `test:schema`, `migrate-effective-db` | ✅ |
| §4 | MikroORM, mapeamento do Money e estratégia transacional justificados | `EntitySchema` sobre tipos de linha (`*.rows.ts`), `Money.fromStored`, `MikroOrmTransactionRunner` (fork por operação) | `mappers-roundtrip`, `orm-global-context` | ✅ (texto do ARCHITECTURE §2: D-05) |
| §5.1 | sem `number` para dinheiro | `shared/money.ts` (`bigint`), colunas `numeric(20,2)` mapeadas como string; grep em `src/` sem `parseFloat`/`toFixed`/`Number(` em dinheiro | `money.test.ts` | ✅ |
| §5.2 | idempotência não depende de memória | só UNIQUEs e inbox no banco | C1, C4 | ✅ |
| §5.3 | não confiar só no FIFO | inbox + UNIQUEs; FIFO é otimização | `consumer-inbox` (reentrega com outro dedupId) | ✅ |
| §5.4 | não publicar antes do commit | só o `OutboxPublisher` chama `SendMessageBatch`, lendo linhas commitadas | C5, C6, C8 | ✅ |
| §5.5 | ledger sem UPDATE/DELETE | `trg_ledger_append_only`, `trg_ledger_no_truncate` | `schema-check.sql` | ✅ |
| §5.6 | sem lock global | `FOR UPDATE` por linha de wallet | C3 | ✅ |
| §5.7 | sem read→calculate→update sem controle | lock + `UPDATE … WHERE version = $expected` | C2, C4 | ✅ |
| §5.8 | correto com várias instâncias | nada de estado de correção em memória; `SKIP LOCKED` nos workers | C4 (3 processos), carga | ✅ |
| §5.9 | unicidade, imutabilidade e não-negatividade no schema | `0001_initial.up.sql` + `0002` (UNIQUEs, CHECKs, triggers, índice parcial) | `test:schema` | ✅ |
| §6.0 | construtor privado + `create`/`from`/`rehydrate`; `rehydrate` sem validar | todas as classes de `domain/` | `wallet.test`, `wager-transaction.test`, `mappers.test` | ✅ |
| §6.1 | Money imutável, escala 2, entradas inválidas rejeitadas, multi-moeda | `Money` congelado, regex estrita, `CurrencyMismatchError` | `money.test.ts` | ✅ |
| §6.2 | Wallet: 1 por player+moeda, saldo ≥ 0, saldo ⇔ ledger, sem lost update, mesma moeda, `version` 1 e +1 só quando o saldo muda | `wallet.ts` (`debit`/`credit` devolvem o lançamento), `uq_wallet_player_currency` | `wallet.test`, `create-wallet`, C2 | ✅ |
| §6.3 | estados, terminais imutáveis, `OPENING` interno, key + payload diferente = conflito | `wager-transaction.ts`, `trg_tx_terminal`, `ck_tx_opening_internal`, `classifyIdempotency` | `wager-transaction.test`, `classify-idempotency.test`, `api.test` | ✅ |
| §6.4 | lançamento imutável, aritmética na factory, ≤ 1 por wallet, LOSS/REJECTED sem lançamento | `ledger-entry.ts` (congelado), `ck_ledger_arithmetic`, `uq_ledger_wallet_tx`, `settleWager` | `wager-rules.test`, `schema-check.sql` | ✅ |
| §6.5 | inbox, financeiro, ledger e outbox na mesma transação SQL | tudo dentro de `runner.financial` | `process-wager.test` (falha antes do commit) | ✅ |
| §7 tabela | BET/WIN/LOSS/REFUND/ROLLBACK | `wager-policy.ts`, `wager-settlement.ts` | `wager-rules.test` | ✅ |
| §7 regras 1–3 | referência obrigatória, mesmo contexto, kinds permitidos | `WagerTransaction.validated`, `checkReference`, `ALLOWED_REFERENCE_KINDS` | `wager-rules.test` | ✅ |
| §7 regra 4 | não reverter duas vezes pelo mesmo tipo | `hasProcessedReversal` + `uq_tx_single_reversal` (qualquer tipo, ADR-007) | unit + schema | ✅ (mais estrito; D-04 no worker) |
| §7 regras 5–6, 9 | valor igual, REJECTED sem efeito, `REVERSAL_INSUFFICIENT_FUNDS` distinto | `checkReference`, `decide` | `wager-rules.test` | ✅ |
| §7 regra 7 | replay devolve o resultado original com o saldo da época | `result_balance_amount` + `_currency` | `process-wager.test` | ✅ (status 201 → 200 no replay, decidido na ADR-010) |
| §7 regra 8 / §7.1 | `PENDING_REFERENCE`, worker com backoff, limite/TTL justificado, `REJECTED` + evento ao esgotar | `resolve-pending-reference.use-case.ts`, `ReferenceRetryPolicy` (12 tentativas ou 1 h) | `pending-worker`, `pending-lease`, C7 | ✅ |
| §7 "interpretações documentadas" | toda interpretação adicional documentada | ARCHITECTURE §8, guia do README | — | 🟡 D-02, D-03 |
| §7.2 | `failureCode` estável e documentado | `failure-code.ts`, ADR-010 §1 | `http-result.test` | ✅ |
| §8 | cenário 100.00 / 2× 80.00; ≥ 3 instâncias; wallets em paralelo | lock pessimista | C2 (5 rodadas), C3, C4 | ✅ |
| §9 | endpoints, cursor estável e opaco | `wallet.controller.ts`, `wagering.controller.ts`, `ledger-cursor.ts` (base64url de `wallet_version`) | `api.test`, `ledger-cursor.test` | ✅ |
| §9 | `Idempotency-Key` obrigatório, hash canônico documentado, conflito ≠ replay | controller (400 `IDEMPOTENCY_KEY_REQUIRED`), `computeWagerPayloadHash`, ADR-004 | `canonical-hash.test`, `api.test` | ✅ |
| §9 | status HTTP distintos e consistentes | `error-envelope.ts`, `toHttpResult` (ADR-010 §2) | `api.test`, `http-result.test` | ✅ |
| §9 | reconciliação sem correção silenciosa (log, métrica, resposta) | `reconcile-wallet.use-case.ts`, `reconciliation.reader.ts` | `reconciliation.test` | ✅ |
| §9 | health live/ready sem auth | `health.controller.ts` (`@Public`) | `health.test` | ✅ |
| §10 | mesmo use case, inbox por `(consumerName, messageId)`, ack só depois do commit | `sqs-wager.consumer.ts` chama o `InstrumentedWagerProcessor` com `inbox` | `consumer-inbox`, C5 | ✅ |
| §10 | negócio → ack, transitório → retry com backoff, permanente → DLQ, limite de tentativas | `classifyConsumerOutcome`, redrive `maxReceiveCount` 5 (`init-sqs.sh`) | `consumer-errors` | ⚠️ D-01 (erros de conexão com `code` caem em `FAILED` → DLQ) |
| §10 | SIGTERM conclui ou devolve visibilidade | `SqsWagerConsumer.stop` (carência + `ChangeMessageVisibility(0)`) | `shutdown.test` | ✅ |
| §11 | atomicidade, publishers concorrentes, crash recovery, duplicata segura | `OutboxPublisher` com `FOR UPDATE SKIP LOCKED`, `MessageDeduplicationId = eventId` | C6, C8, `outbox-publisher` | ✅ (vazão baixa: ADR-012) |
| §11 | 4 eventos mínimos, envelope abstrato, `eventType`/`version` no tipo, `MoneyProps` | `integration-event.ts`, `wagering-events.ts` | `messaging.test` | ✅ (D-03 para `WALLET_NOT_FOUND`) |
| §12 | logs JSON com IDs, sem dados sensíveis, métricas mínimas, health separados | `infrastructure/log.ts` (pino + redação), `wager-metrics.ts` (18 métricas) | `logging`, `log-redaction`, `metrics-*` | ✅ |
| §13 | unit, integração e concorrência 1–8 com invariante final | `test/unit` (33), `test/integration` (26), `test/concurrency` C1–C8; todos os arquivos de integração e concorrência chamam `assertLedgerConsistent` (conferido por grep) | `bun run test` (G7: 582 pass) | ✅ |
| §14 | README com setup e comandos, ARCHITECTURE com decisões e limitações | guia no topo do README, ARCHITECTURE §16 | — | ✅ (D-05, D-07) |
| §14 opcional | `bun run test:load` com relatório honesto | `test/load/`, `REPORT.md` | rodada `53d712c` | ✅ |

---

## 4. Matriz ADR → código (a *Decision* está implementada?) e ADR → README

| ADR | Decision no código | Contraria o README? | Observação |
|---|---|---|---|
| 001 lock pessimista | ✅ `lockById` primeira leitura, `lock_timeout 2s`, `statement_timeout 5s`, um lock por transação, worker trava a wallet primeiro | não | R1 (`idle_in_transaction_session_timeout` na transação financeira) é *Suggest*, não adotado. Gatilho de revisão disparado (D-06). |
| 002 MikroORM | ✅ `EntitySchema` sobre linhas, Money em duas colunas string, fork por operação, `allowGlobalContext: false`, sem `version: true`, UPDATE com `WHERE version`, migrations só SQL | não | ARCHITECTURE §2 descreve o lock de outro jeito (D-05). |
| 003 Money bigint | ✅ regex estrita, `bigint`, sem multiplicação | não | R2 (teto de saldo) e R5 (lista de moedas) não adotados; um estouro de `numeric(20,2)` hoje vira `FAILED` (ligado a D-01). |
| 004 idempotência | ✅ inbox com hash de envelope sob o lock, tabela de 5 casos (`classifyIdempotency`), retry de `23505` só nas duas constraints, `WALLET_NOT_FOUND` sem reservar a key | não (ver D-03) | R5 (normalizar UUID) não adotado, registrado no ARCHITECTURE §16. |
| 005 outbox | ✅ transação curta com timeouts de 10 s, lote 10, uma `SendMessageBatch`, resultado por entrada, cliente com `maxAttempts 1` e 5 s, pool de 2 | não | R7 (índice parcial) não criado; gatilho de revisão disparado (D-06). |
| 006 Keycloak | ✅ realm com 3 clients, `jose` + JWKS, fail-closed, leitura filtrada por dono (404), wallet/ledger só `operator` | não | — |
| 007 uma reversão | ✅ no fluxo principal; 🟡 no worker (D-04) | não (mais estrita) | Interpretação 7 (REFUND depois de WIN aceito) documentada; o caso inverso não (D-02). |
| 008 ambiente de testes | ✅ compose de testes isolado, app por `Bun.spawn`, portas deslocadas, guarda do banco | não | — |
| 009 pendências | ✅ claim `SKIP LOCKED` + lease 30 s, wallet primeiro, revalida lease, irmãs mais antigas primeiro, 12 tentativas / 1 h | não | — |
| 010 contrato de erros | ✅ tabela §2 (`toHttpResult`), envelope, `FAILED` em transação nova; ⚠️ §3 mais largo que o decidido (D-01) | não | — |
| 011 consumer | ✅ long poll 20 s, até 8 grupos em paralelo, tabela de destino, DLQ explícita só com envio confirmado, backoff `min(2^n, 60)`, shutdown com carência | não | — |
| 012 vazão da outbox | *Proposed*, nada implementado (correto) | — | D-06 |
| 013 hot wallet | *Proposed*, nada implementado (correto) | — | D-06 |

---

## 5. Documentação desatualizada (D-07)

| Arquivo | O que está velho | Quem corrige |
|---|---|---|
| `docs/gates/handoff.md` | tabela diz G6 "PR #6 aguardando merge" e G7 "autorizado agora"; o G6 entrou em `2b6c947` e o G7 em `c620567` | **só o João** (AGENTS.md) |
| `MEMORY.md` → "Estado atual" | dizia branch `g7-delivery`, "G6 no PR #6 (aguarda merge)" e "merge do #6 e depois do G7" como próximo passo | **corrigido nesta branch** (entrada nova no Log + "Estado atual" reescrito) |
| `README.md` (guia, linha 121) | "11 ADRs"; são 13 (2 *Proposed*) | arquiteto (o guia pode ser editado; o enunciado não) |
| `ARCHITECTURE.md` §2 (linha 39) | lock "não `LockMode`" (D-05) | arquiteto |
| `docs/spec/02-database.md` (linha 175) | "Migration 0002 (G3, **a criar**…)"; ela existe desde o G3 | arquiteto |
| `docs/design/01-use-cases.md` (linha 114) | reconciliação com `COALESCE(SUM(...), 0)::numeric(20,2)` por direção; o código usa `round(net, 2)` sem cast e a flag `in_range` (plano do G6, D14), para não estourar com `22003` | arquiteto |

---

## 6. Achados menores, sem ação obrigatória

- **Replay devolve 200 em vez do 201 original.** O README §9 pede "mesma resposta"; o corpo é o mesmo e a ADR-010 decidiu o status. Vale citar na apresentação.
- **Defesa extra no schema (além do README §5.9).** O `transaction_id` do ledger não é amarrado à mesma wallet da transação (FK só pelo `id`), e o banco não impede um lançamento para uma transação `LOSS`/`REJECTED`. O domínio e o use case garantem isso; o README §5.9 só exige unicidade, imutabilidade e não-negatividade, que estão no schema.
- **UUID em maiúsculas** (`z.uuid()` aceita) vira `PLAYER_WALLET_MISMATCH`: já é limitação documentada (ARCHITECTURE §16).
- ***Suggest* não adotados** e já listados como limitação: fast path de replay, pools separados, limite de tentativas da outbox, versão do algoritmo de hash.

---

## 7. O que esta revisão não cobriu

- Não rodei integração, concorrência nem carga (outras duas threads fazem testes e code review exaustivos). Os achados D-01 e D-02 foram conferidos com scripts que usam as classes reais do repositório (apêndices), não contra um PostgreSQL de verdade.
- Não revisei `test/load/` nem `scripts/smoke-dev.ts` linha a linha.

---

## Apêndice A — classificação de erros de banco (D-01)

Rodado com `bun` a partir do checkout, importando o `@mikro-orm/postgresql` do próprio `node_modules` (para o `instanceof DriverException` ser o mesmo da app):

```ts
import { DriverException, DeadlockException } from '<repo>/node_modules/@mikro-orm/postgresql';
import { normalizeDatabaseError } from '<repo>/src/database/transaction-runner';
import { classifyPersistenceError } from '<repo>/src/application/persistence-error';
const mk = (msg: string, code?: string) => Object.assign(new Error(msg), code ? { code } : {});
for (const [label, e] of [
  ['ECONNRESET (socket)', new DriverException(mk('read ECONNRESET', 'ECONNRESET'))],
  ['ETIMEDOUT (socket)', new DriverException(mk('connect ETIMEDOUT', 'ETIMEDOUT'))],
  ['40P01 deadlock', new DeadlockException(mk('deadlock detected', '40P01'))],
  ['40001 serialization', new DeadlockException(mk('could not serialize', '40001'))],
  ['22003 numeric overflow', new DriverException(mk('numeric field overflow', '22003'))],
  ['25P02 in failed tx', new DriverException(mk('current transaction is aborted', '25P02'))],
  ['sem code', new DriverException(mk('Connection terminated unexpectedly'))],
] as const) console.log(label, '→', classifyPersistenceError(normalizeDatabaseError(e)).type);
```

Saída: os seis primeiros → `INVARIANT`; "sem code" → `TRANSIENT`.

## Apêndice B — WIN e LOSS sobre a mesma BET (D-02)

```ts
// wallet BRL com 100.00; BET 10.00 PROCESSED (externalId "bet")
decide({ tx: WIN 50.00 ref "bet", wallet, reference: bet, referenceAlreadyReversed: true })  // → APPLY
decide({ tx: WIN 50.00 ref "bet" (2º), wallet, reference: bet, referenceAlreadyReversed: false }) // → APPLY
decide({ tx: LOSS 0.00 ref "bet", wallet, reference: bet, referenceAlreadyReversed: false })   // → NO_BALANCE_EFFECT
```
