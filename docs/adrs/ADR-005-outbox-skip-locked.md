# ADR-005: Transactional outbox com FOR UPDATE SKIP LOCKED

## Status
Accepted

## Context
FACT README §5.4: não publicar antes do commit (eliminatório). §11: atomicidade entre tx, saldo, ledger, inbox e evento; múltiplos publishers sem perder nem duplicar indefinidamente; cenário commit → crash → outra instância publica → duplicata segura.

## Decision
Eventos gravados em `outbox_messages` na transação financeira. `OutboxPublisher` roda em toda instância: transação curta com `SELECT … WHERE published_at IS NULL AND next_attempt_at <= now() ORDER BY occurred_at LIMIT 50 FOR UPDATE SKIP LOCKED` → `SendMessageBatch` para `wagering-events.fifo` com `MessageDeduplicationId = eventId` → `published_at = now()` → commit. Falha de publicação: `attempts++`, `next_attempt_at` com backoff exponencial (máx 5 min), `last_error`.

## Alternatives considered
- **Lease (`locked_until`) e publicação fora da transação** — não segura conexão durante I/O; mais estado. Evolução se o lag crescer.
- **LISTEN/NOTIFY para baixa latência** — otimização, não substitui polling.
- **CDC (Debezium)** — infra pesada para o escopo.

## Consequences
Entrega at-least-once com ordem aproximada por `occurred_at`; consumidores deduplicam por `eventId`.

## Risks
Conexão presa durante a chamada SQS → lote pequeno + timeout do SDK de 5 s.

## Revisit conditions
`outbox_lag_seconds` p95 > 5 s no teste de carga.

## Evidence
Integração: dois publishers sobre a mesma outbox (sem duplicidade de claim); crash após commit e antes de publicar → outra instância publica.

## Confidence
Alta.
