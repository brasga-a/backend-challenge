# ADR-007: Uma reversão por referência, qualquer tipo

## Status
Accepted

## Context
FACT README §7 regra 4: "uma referência não pode ser revertida duas vezes **pelo mesmo tipo** de operação". O texto não proíbe REFUND **e** ROLLBACK da mesma BET — o que creditaria o jogador duas vezes.

## Decision
Uma transação referenciada pode ter **no máximo uma reversão `PROCESSED`**, seja REFUND ou ROLLBACK. Segunda tentativa → `REJECTED / ALREADY_REVERSED`. Schema: `UNIQUE (reference_transaction_id) WHERE status='PROCESSED' AND kind IN ('REFUND','ROLLBACK')`. Reverter uma reversão (ROLLBACK de REFUND) continua permitido: é outra referência.

- `ck_tx_reversal_resolved` (migration 0002) exige `reference_transaction_id` em toda reversão `PROCESSED`, para o índice não deixar NULL escapar (R3).
- Violação de `uq_tx_single_reversal` → reexecuta uma vez em fork novo; sob o lock vira `REJECTED / ALREADY_REVERSED` + `WagerTransactionRejected`; log `warn` + `reversal_unique_violation_total` (R2).
- **BET com resultado não volta (R1 promovido no G8, decisão do arquiteto em 2026-11-28 23:24 BRT: "rejeitar qualquer liquidação depois da primeira na mesma BET"):** REFUND/ROLLBACK que referencia uma BET com WIN/LOSS `PROCESSED` ainda não desfeito por ROLLBACK `PROCESSED` → `REJECTED / REFERENCE_ALREADY_SETTLED` + `WagerTransactionRejected`, sem ledger nem saldo. O provedor desfaz o WIN (ROLLBACK do WIN) e então reverte a BET. Consulta `hasActiveSettlement` sob o lock da wallet, depois de `alreadyReversed` (já revertida tem prioridade). Sem índice no schema: resultado e reversão da mesma BET são da mesma wallet, então o `FOR UPDATE` serializa as duas. O caminho inverso (resultado depois de reversão, ou dois resultados) é a ADR-014.
- **Worker (G8; conformidade D-04):** a mesma violação no `PendingReferenceWorker` também reexecuta uma vez na hora e conta `reversal_unique_violation_total`, em vez de esperar o lease de 30 s.

## Alternatives considered
- **Interpretação literal (uma por tipo)** — permite crédito duplo REFUND+ROLLBACK sobre a mesma BET.

## Consequences
Regra mais estrita que o enunciado; documentada como interpretação.

## Risk

**R1. Crédito duplo por referências diferentes da mesma rodada.** Nível: **grave**. *Promovido à Decision no G8* (só para resultados que referenciam a BET; WIN sem referência na mesma rodada segue fora). A regra protege só a mesma referência. Uma BET já liquidada por WIN ainda aceita REFUND (ou ROLLBACK da BET): BET 10 → WIN 20 → REFUND 10 devolve a aposta e mantém o prêmio. É exatamente o crédito duplo que esta ADR quer evitar, só que por outro caminho.

*Suggest*: rejeitar REFUND/ROLLBACK de uma BET que tenha WIN/LOSS `PROCESSED` na mesma rodada (referenciando a BET ou com o mesmo `round_id`) com um novo código `REFERENCE_ALREADY_SETTLED`; o provedor deve primeiro fazer ROLLBACK do WIN. A consulta roda sob o lock da wallet, como `alreadyReversed`. Registrar como interpretação no ARCHITECTURE §8 e cobrir com teste unitário (BET → WIN → REFUND rejeitado; BET → WIN → ROLLBACK(WIN) → REFUND aceito).

**R2. Violação de `uq_tx_single_reversal` não tem tratamento definido.** Nível: **moderado**. O desenho de `ProcessWagerTransactionUseCase` só mapeia `23505` de `uq_tx_provider_key`/`uq_tx_provider_external`. Se a rede de segurança disparar (bug na consulta `alreadyReversed` ou caminho que não trava a wallet), o erro vira 500/`FAILED` ou retry infinito do SQS até a DLQ, em vez de `REJECTED / ALREADY_REVERSED` auditável.

*Suggest*: tratar `23505` em `uq_tx_single_reversal` como "reexecutar uma vez": na segunda execução, sob o lock, `alreadyReversed = true` e o resultado é `REJECTED / ALREADY_REVERSED` com `WagerTransactionRejected`. Logar em nível warn e contar em métrica (`reversal_unique_violation_total`), porque indica que a checagem de domínio falhou. Teste de integração forçando a violação.

**R3. O índice parcial ignora `reference_transaction_id` nulo.** Nível: **moderado**. Índice único não compara `NULL`; uma reversão gravada como `PROCESSED` sem `reference_transaction_id` (ex.: bug no `markProcessed`) escapa da garantia sem nenhum erro. `ck_tx_reference_required` só exige a referência externa.

*Suggest*: adicionar `CONSTRAINT ck_tx_reversal_resolved CHECK (status <> 'PROCESSED' OR kind NOT IN ('REFUND','ROLLBACK') OR reference_transaction_id IS NOT NULL)` e o caso correspondente em `test/schema/schema-check.sql`.

**R4. Vencedor não determinístico entre reversões pendentes da mesma referência.** Nível: **moderado**. Se REFUND e ROLLBACK da mesma BET chegarem antes dela, ambos ficam `PENDING_REFERENCE`. O worker reivindica por `next_attempt_at`, que depende do backoff de cada uma, não da ordem de chegada; quem vence (e qual código cada uma recebe) varia entre execuções, o que dificulta auditoria e reprodução.

*Suggest*: ao resolver uma pendente, sob o lock da wallet, processar antes as pendentes mais antigas da mesma `(provider_id, reference_external_transaction_id)` (ordem por `created_at, id`, usando `ix_tx_ref_external`). Assim a primeira reversão recebida vence e a segunda recebe `ALREADY_REVERSED`. Teste: REFUND e ROLLBACK pendentes, BET chega, REFUND (mais antigo) é aplicado.

**R5. Avaliador esperar a leitura literal ("uma por tipo").** Nível: **baixo**. Um cenário de teste externo com REFUND e depois ROLLBACK da mesma BET esperaria `PROCESSED` e receberia `REJECTED`.

*Suggest*: manter a decisão (é a financeiramente segura), mas torná-la visível: listar em "interpretações adotadas" no README, devolver `ALREADY_REVERSED` com mensagem que cite a regra (“referência já revertida por REFUND/ROLLBACK”), manter o teste nomeado com "ADR-007" e destacar o exemplo de crédito duplo na apresentação.

**R6. REFUND desfeito por ROLLBACK bloqueia novo REFUND da BET.** Nível: **baixo**. Após BET → REFUND → ROLLBACK(REFUND), a BET volta a estar "não reembolsada" do ponto de vista do saldo, mas o REFUND original continua `PROCESSED` e ocupa o índice; um novo REFUND legítimo recebe `ALREADY_REVERSED` e não há caminho de correção.

*Suggest*: aceitar e documentar como comportamento esperado (cadeia de correção limitada a uma volta; casos além disso vão para ajuste operacional). Cobrir com teste unitário para que a regra fique explícita e não seja "corrigida" por engano.

**R7. Evidência de concorrência não cobre tipos mistos.** Nível: **baixo**. INV-F09 prevê teste com 2 REFUNDs paralelos; o risco real desta ADR é REFUND ∥ ROLLBACK paralelos e a mistura entre fluxo principal e worker de pendentes. O teste de schema cobre REFUND + ROLLBACK, mas só em inserção sequencial.

*Suggest*: adicionar teste de integração com REFUND e ROLLBACK da mesma BET disparados em paralelo (API e consumer), e um com um deles vindo do `PendingReferenceWorker`; asserção: exatamente uma reversão `PROCESSED`, um único crédito no ledger e reconciliação consistente.

## Revisit conditions
Requisito explícito de cadeia REFUND→ROLLBACK sobre a mesma BET.

## Evidence
Unit: REFUND após ROLLBACK da mesma BET → `ALREADY_REVERSED`. Integração: índice único parcial rejeita inserção direta.

## Confidence
Média-alta — interpretação conservadora do ponto de vista financeiro.
