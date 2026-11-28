# ADR-004: Idempotência em duas camadas persistentes

## Status
Accepted

## Context
FACT README §3: entrega at-least-once. §5.2: proibido cache em memória como garantia. §9: header `Idempotency-Key` é a fonte da verdade; payloadHash de JSON canônico; mesma key + payload diferente = conflito. §10: inbox por `(consumerName, messageId)`.

## Decision
1. **Inbox** (`PK consumer_name, message_id`), inserida na mesma transação SQL — deduplica redelivery de transporte.
2. **Transação de negócio** com `UNIQUE (provider_id, idempotency_key)` e `UNIQUE (provider_id, external_transaction_id)` — deduplica a operação, venha de HTTP ou SQS.
3. `payloadHash = sha256_hex(canonicalJson(campos de negócio))`; canonicalJson = chaves ordenadas recursivamente, sem espaços, campos `undefined` omitidos.
4. Replay devolve o resultado **persistido** (`status`, `failureCode`, `result_balance_amount`), não recalculado. Rejeições também são persistidas e replayadas.
5. Checagem feita **sob o lock da wallet** (ADR-001); violação `23505` residual → reexecuta uma vez.

## Alternatives considered
- **Tabela `idempotency_keys` separada com resposta HTTP serializada** — genérico, mas duplica estado da transação e não cobre SQS da mesma forma.
- **Só inbox** — não cobre a mesma operação vinda por HTTP e SQS, nem reenvio com novo `messageId`.
- **SQS FIFO dedup** — janela de 5 min, não é garantia (§5.3).

## Consequences
Resposta idêntica em qualquer reenvio; conflito detectado de forma determinística.

## Risks
Wallet inexistente não é persistida → idempotência "natural" (sempre 422 igual) — aceito.

## Revisit conditions
Provedores exigirem idempotência entre providers diferentes (hoje escopo é por provider).

## Evidence
Unit: hash canônico estável a ordem de chaves; key com payload divergente. Concorrência 1 (50×). Integração: inbox + redelivery.

## Confidence
Alta.
