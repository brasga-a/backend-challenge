# ADR-010: Contrato de erros — failureCode, status HTTP e FAILED

## Status
Accepted

## Context
FACT README §7.2: toda rejeição carrega um `failureCode` estável, legível por máquina, suficiente para o provedor decidir se reenvia, corrige ou desiste; taxonomia "definida e documentada" pelo candidato. §9: o mapeamento HTTP é decisão do candidato, mas precisa distinguir, de forma consistente em todos os endpoints, payload inválido, conflito de idempotência, rejeição de negócio, aceite pendente e falha transitória. §6.3: `FAILED` = "erro permanente de infraestrutura (terminal, auditável)". §7 regra 7: replay devolve o resultado original, incluindo o saldo observado.

Até aqui isso vivia só em ARCHITECTURE §7, §8.1 e §12; ADR-004 fixa a regra de replay.

## Decision

### 1. Taxonomia
`FailureCode` (persistido em `wager_transactions.failure_code`) e `RequestErrorCode` (só no envelope de erro, nunca persistido), como em `src/modules/wagering/domain/failure-code.ts`:

| Código | Onde | Tipo | Provedor deve |
|---|---|---|---|
| `VALIDATION_ERROR`, `INVALID_MONEY`, `KIND_NOT_ALLOWED`, `IDEMPOTENCY_KEY_REQUIRED` | request | payload | corrigir e reenviar |
| `IDEMPOTENCY_CONFLICT`, `WALLET_ALREADY_EXISTS` | request | conflito | não reenviar; investigar |
| `INSUFFICIENT_FUNDS` | tx `REJECTED` | negócio | desistir |
| `REVERSAL_INSUFFICIENT_FUNDS` | tx `REJECTED` | negócio | escalar para operação |
| `CURRENCY_MISMATCH`, `PLAYER_WALLET_MISMATCH` | tx `REJECTED` | negócio | corrigir payload |
| `WALLET_NOT_FOUND` | request (não persiste, não reserva a key) | negócio | corrigir payload ou criar a wallet |
| `REFERENCE_NOT_FOUND` (após TTL), `REFERENCE_MISMATCH`, `REFERENCE_KIND_NOT_ALLOWED`, `REFERENCE_NOT_PROCESSED`, `AMOUNT_MISMATCH`, `ALREADY_REVERSED`, `REFERENCE_ALREADY_SETTLED` (ADR-014) | tx `REJECTED` | negócio (referência) | desistir ou corrigir |
| `BALANCE_LIMIT_EXCEEDED` (G8) | tx `REJECTED` | limite do sistema: o crédito passaria do teto de `numeric(20,2)` | escalar para operação |
| `TRANSIENT_UNAVAILABLE`, `LOCK_TIMEOUT` | request | infra transitória | reenviar com backoff |
| `INTERNAL_INVARIANT_VIOLATION` | tx `FAILED` | infra permanente | escalar |

Código novo só entra com atualização desta tabela.

### 2. Resposta de `POST /wagering/transactions` por estado

| Caso | HTTP | Corpo | `failureCode` | `retryable` | `balance` | `idempotentReplay` |
|---|---|---|---|---|---|---|
| PROCESSED, nova | 201 | resultado | `null` | — | saldo após a operação | `false` |
| PROCESSED, replay | 200 | resultado | `null` | — | saldo persistido da época | `true` |
| REJECTED, nova | 422 | resultado | código | `false` | saldo observado, **na moeda da wallet** | `false` |
| REJECTED, replay | 422 | resultado | código | `false` | saldo persistido da época | `true` |
| PENDING_REFERENCE, nova | 202 | resultado | `null` | — | `null` | `false` |
| PENDING_REFERENCE, replay (ainda pendente) | 202 | resultado | `null` | — | `null` | `true` |
| replay depois que o worker resolveu | 200 ou 422 conforme o estado atual | resultado | conforme | conforme | persistido na resolução | `true` |
| FAILED (nova ou replay) | 500 | envelope de erro + `transactionId` | `INTERNAL_INVARIANT_VIOLATION` | `false` | — | conforme |
| `WALLET_NOT_FOUND` | 422 | envelope de erro, sem `transactionId` | `WALLET_NOT_FOUND` | `false` | — | — |
| payload inválido, header ausente, `OPENING` | 400 | envelope de erro | código de request | `false` | — | — |
| conflito de idempotência (ADR-004 Decision 5) | 409 | envelope de erro | `IDEMPOTENCY_CONFLICT` | `false` | — | — |
| falha transitória (DB, SQS, lock/statement timeout, pool) | 503 + `Retry-After` | envelope de erro | `TRANSIENT_UNAVAILABLE`/`LOCK_TIMEOUT` | `true` | — | — |

"Resultado" = `{transactionId, status, failureCode, balance, idempotentReplay}` (spec/03). Os demais endpoints usam o mesmo envelope e os mesmos status para as mesmas situações (spec/03). **Regra:** o status HTTP decide se pode reenviar; o `failureCode` diz por quê.

Moeda do `balance`: persistida em `result_balance_currency` (migration 0002), para que o replay de `CURRENCY_MISMATCH` saia na moeda da wallet, não na da operação.

### 3. `FAILED`
- Usado só para `INTERNAL_INVARIANT_VIOLATION`: CHECK/trigger violado (`23514`, `P0001`), `23505` fora das constraints tratadas (ADR-004, ADR-007, ADR-014), `affectedRows ≠ 1` no `UPDATE … WHERE version`, inbox com hash igual sem tx.
- **Classificação pelo SQLSTATE (G8; revisões B G1/B2 e conformidade D-01):** `code` do driver só é SQLSTATE se casar com `^[0-9A-Z]{5}$`; errno de socket (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`…) é queda de conexão → transitório. São `INVARIANT` só as classes determinísticas, que repetir nunca resolve: `22` (dado), `23` (integridade, fora das constraints tratadas), `42` (sintaxe/privilégio), `P0` (raise) e `XX` (interno). Todo o resto (`08`, `25`, `40` deadlock/serialização, `53`, `55`, `57`, `58`, código desconhecido, sem código) → transitório (503 / retry). Implementa o R1.
- O corpo do 503 traz mensagem fixa por código; a mensagem do driver (que pode ter SQL e valores) fica só no log.
- A transação financeira sofre rollback; o use case grava, numa **transação nova**, a `WagerTransaction` em `FAILED` com o mesmo `idempotency_key`/`external_transaction_id`/`payload_hash`, sem ledger, sem mudança de saldo e sem evento. Log `error` + métrica `wager_transactions_total{status="FAILED"}`.
- Se essa gravação também falhar, responde 500 e loga; o reenvio cai no fluxo normal.
- Reenvio de uma tx `FAILED` → replay com o mesmo 500 (terminal). No SQS, `FAILED` é erro permanente (DLQ).

## Alternatives considered
- **422 para FAILED** — misturaria bug interno com regra de negócio; o provedor "desistiria" de algo que é nosso.
- **Não persistir FAILED** — perde a auditoria pedida em §6.3 e deixa o reenvio repetir o bug.
- **Replay de rejeição com 200** — o provedor teria de ler o corpo para saber se foi rejeitado; §9 pede distinção pelo status.

## Consequences
O provedor decide pelo status: 4xx não reenvia (exceto corrigir payload), 503 reenvia, 202 espera. O replay de `PENDING_REFERENCE` muda de 202 para 200/422 quando o worker resolve.

## Risk
**R1. FAILED gravado por engano esconde um bug transitório.** *Nível: baixo.* *(Implementado no G8, §3.)* Um erro de infra classificado como invariante vira terminal. *Suggest*: classificar só pelos SQLSTATE/constraints listados; qualquer outro erro é transitório (503).

## Revisit conditions
Provedores pedirem códigos por subtipo, ou um novo estado terminal.

## Evidence
Integração: uma asserção por linha da tabela §2 (incl. replay de `CURRENCY_MISMATCH` em USD numa wallet BRL e replay após resolução do worker). Unit: classificação de erros de banco.

## Confidence
Alta.
