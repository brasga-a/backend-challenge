# ADR-014: Um resultado por BET

## Status
Accepted (decisão do arquiteto em 2026-11-28 23:24 BRT: "rejeitar qualquer liquidação depois da primeira na mesma BET")

## Context
FACT README §7: WIN "pode referenciar a `BET` da mesma rodada"; LOSS "registra o resultado sem mover saldo"; §3: o sistema "não pode duplicar créditos"; §7 termina com "qualquer interpretação adicional adotada deve ser documentada". Até o G7 o código aceitava BET → REFUND → WIN (aposta devolvida **e** prêmio pago), BET → LOSS → WIN e BET → WIN → WIN (revisão B M2, conformidade D-02). Nenhum documento registrava essa escolha.

## Decision
- Uma BET tem **no máximo um resultado `PROCESSED`** (WIN ou LOSS que a referencia). O segundo → `REJECTED / REFERENCE_ALREADY_SETTLED` + `WagerTransactionRejected`, sem ledger nem saldo.
- WIN/LOSS que referencia uma BET **já revertida** (REFUND/ROLLBACK `PROCESSED`) → `REJECTED / ALREADY_REVERSED`.
- As duas checagens rodam sob o `FOR UPDATE` da wallet (`hasProcessedReversal`, `hasProcessedSettlement`), na ordem: contexto → kind → status → já revertida → já liquidada → saldo.
- **Schema (migration 0003):** `uq_tx_single_settlement UNIQUE (reference_transaction_id) WHERE status='PROCESSED' AND kind IN ('WIN','LOSS')` e `ck_tx_settlement_resolved` (WIN/LOSS `PROCESSED` com referência externa precisa ter `reference_transaction_id`, senão o índice não compara NULL). Violação do índice → reexecuta uma vez em fork novo (como a ADR-007), log `warn` + `settlement_unique_violation_total`, no fluxo principal e no worker.
- **Fora da regra:** WIN/LOSS sem referência (o README permite WIN sem referência) A regra inversa (REFUND/ROLLBACK de BET com resultado → `REFERENCE_ALREADY_SETTLED`) está na ADR-007 (R1 promovido no G8).
- Pendências: com a referência ausente, o WIN fica `PENDING_REFERENCE` (ADR-009); quando a BET chega, o resultado pendente mais antigo vence (ADR-009, ordem entre pendentes, também no fluxo principal).

## Alternatives considered
- **Aceitar e documentar** (vários prêmios por rodada) — possível em jogos com bônus, mas o arquiteto preferiu a opção segura; um prêmio extra pode vir como WIN sem referência.
- **Um resultado por `round_id`** — mais estrito, mas o README liga o resultado à BET, não à rodada.

## Consequences
O provedor que quiser corrigir um resultado faz ROLLBACK do WIN errado; o índice continua impedindo um segundo resultado `PROCESSED` da mesma BET (o WIN revertido continua `PROCESSED`, então o 2º WIN segue rejeitado). Código novo na tabela da ADR-010.

## Risk
**R1. Base existente com dois resultados para a mesma BET.** *Nível: baixo.* O `CREATE UNIQUE INDEX` da 0003 falha e a migration inteira volta. *Suggest*: listar e corrigir os dados antes; não afrouxar o índice.

## Revisit conditions
Provedor com jogos de vários prêmios por BET.

## Evidence
Unit (`wager-rules.test.ts`, "um resultado por BET"); integração (`g8-rules.test.ts`: as três sequências do repro r7 e 10 WINs paralelos em duas instâncias → um aplicado); schema (`schema-check.sql`, 0003).

## Confidence
Alta.
