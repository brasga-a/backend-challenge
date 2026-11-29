# ADR-009: Reprocessamento de referências pendentes

## Status
Accepted

## Context
FACT README §7 regra 8: referência ausente → `PENDING_REFERENCE` e reprocessar depois. §7.1: worker agendado com backoff exponencial; limite de tentativas ou TTL "definido e justificado por você"; esgotado → `REJECTED` com `failureCode` de referência inexistente e evento publicado. §13 concorrência 7: ROLLBACK/REFUND antes da referência. Até aqui isso vivia só em ARCHITECTURE §9 e `design/01`.

## Decision
- **Entrada em pendência:** REFUND/ROLLBACK (e WIN/LOSS que informam `referenceExternalTransactionId`) cuja referência não existe → `PENDING_REFERENCE`, `attempts = 0`, `next_attempt_at = now + 1 s`, evento `WagerTransactionPendingReference`. Referência existente mas ainda `PENDING_REFERENCE` → a dependente também fica pendente.
- **Política** (`ReferenceRetryPolicy.DEFAULT`, configurável por env nos testes): backoff `min(base · 2^n, 5 min)` com base 1 s (1 s, 2 s, 4 s … 5 min); esgota com **12 tentativas ou 1 h** desde `created_at`, o que vier antes. Esgotado → `REJECTED / REFERENCE_NOT_FOUND` + `WagerTransactionRejected`.
- **Worker** (`PendingReferenceWorker`, em todas as instâncias, a cada 1 s, lote 20):
  1. *Claim* numa transação curta, sem lock de wallet: `SELECT … WHERE status='PENDING_REFERENCE' AND next_attempt_at <= now() ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED`, e `UPDATE … SET next_attempt_at = now() + 30 s` como lease, guardando o valor gravado.
  2. Para cada id, transação própria em fork novo: wallet `FOR UPDATE` primeiro (ADR-001), depois a tx `FOR UPDATE`. Se o status não é mais `PENDING_REFERENCE` **ou** `next_attempt_at` difere do lease gravado, o claim venceu ou foi substituído → pula.
  3. Resolve a referência e chama `settleWager()`, que decide entre aplicar, rejeitar, reagendar (`scheduleReferenceRetry`, sem evento novo) ou esgotar. A escrita é um `UPDATE` da tx + ledger/wallet/outbox como no fluxo principal.
- **Ordem entre pendentes da mesma referência:** ao resolver, processa antes as pendentes mais antigas da mesma `(provider_id, reference_external_transaction_id)` (`created_at, id`), para a primeira reversão recebida vencer (ADR-007 R4). **No fluxo principal também (G8; revisão A M2):** uma operação nova com referência já terminal resolve antes, sob o mesmo lock da wallet, as pendentes mais antigas da mesma referência (mesmo código do worker, `settleLockedPending`), e só então é decidida. Assim REFUND pendente → BET → ROLLBACK aplica o REFUND e rejeita o ROLLBACK com `ALREADY_REVERSED`. Vale igual para resultados (ADR-014): o WIN pendente mais antigo vence o WIN novo.
- **Justificativa do limite:** provedores entregam a referência em segundos; 1 h cobre uma indisponibilidade curta do provedor ou do broker sem deixar uma reversão em aberto indefinidamente.

## Alternatives considered
- **Reprocessar no momento em que a referência chega** (gatilho no fluxo principal) — menor latência, mas o fluxo principal passaria a tocar outras linhas e o worker continuaria necessário para o TTL.
- **Sem TTL, só por tentativas** — 12 tentativas com teto de 5 min dão ~45 min; o TTL deixa o limite explícito e independente do backoff.

## Consequences
Referência que chega depois do TTL não reverte nada; o provedor precisa reenviar com novo `externalTransactionId` (limitação em ARCHITECTURE §16).

## Risk
**R1. Lease vencido processa duas vezes.** *Nível: baixo.* Um lote lento pode perder o lease para outra instância. *Suggest*: a revalidação do passo 2 (status + `next_attempt_at` igual ao lease) sob o lock da wallet torna o segundo processamento um no-op.

## Revisit conditions
Provedores com atraso típico de referência acima de minutos, ou backlog de pendentes visível em `pending_reference_transactions`.

## Evidence
Concorrência C7 (REFUND antes da BET → aplicado pelo worker; saldo final = inicial). Integração com TTL curto → `REFERENCE_NOT_FOUND` + evento. Integração com dois workers e lease expirado → um único processamento.

## Confidence
Alta.
