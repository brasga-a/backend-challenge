# ADR-007: Uma reversão por referência, qualquer tipo

## Status
Accepted

## Context
FACT README §7 regra 4: "uma referência não pode ser revertida duas vezes **pelo mesmo tipo** de operação". O texto não proíbe REFUND **e** ROLLBACK da mesma BET — o que creditaria o jogador duas vezes.

## Decision
Uma transação referenciada pode ter **no máximo uma reversão `PROCESSED`**, seja REFUND ou ROLLBACK. Segunda tentativa → `REJECTED / ALREADY_REVERSED`. Schema: `UNIQUE (reference_transaction_id) WHERE status='PROCESSED' AND kind IN ('REFUND','ROLLBACK')`. Reverter uma reversão (ROLLBACK de REFUND) continua permitido: é outra referência.

## Alternatives considered
- **Interpretação literal (uma por tipo)** — permite crédito duplo REFUND+ROLLBACK sobre a mesma BET.

## Consequences
Regra mais estrita que o enunciado; documentada como interpretação.

## Risks
Avaliador esperar a leitura literal → justificativa explícita aqui e na apresentação.

## Revisit conditions
Requisito explícito de cadeia REFUND→ROLLBACK sobre a mesma BET.

## Evidence
Unit: REFUND após ROLLBACK da mesma BET → `ALREADY_REVERSED`. Integração: índice único parcial rejeita inserção direta.

## Confidence
Média-alta — interpretação conservadora do ponto de vista financeiro.
