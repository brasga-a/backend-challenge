# ADRs

| ID | Título | Status |
|---|---|---|
| [ADR-001](ADR-001-pessimistic-wallet-lock.md) | Lock pessimista por wallet | Accepted |
| [ADR-002](ADR-002-mikroorm.md) | MikroORM com EntitySchema (domínio sem decorators) | Accepted |
| [ADR-003](ADR-003-money-bigint-strict-scale.md) | Money em bigint com escala estrita de 2 casas | Accepted |
| [ADR-004](ADR-004-idempotency-two-layers.md) | Idempotência em duas camadas persistentes | Accepted |
| [ADR-005](ADR-005-outbox-skip-locked.md) | Transactional outbox com `FOR UPDATE SKIP LOCKED` | Accepted |
| [ADR-006](ADR-006-keycloak-client-credentials.md) | Keycloak com client credentials (Provider/Operator) | Accepted |
| [ADR-007](ADR-007-single-reversal-per-reference.md) | Uma reversão por referência, qualquer tipo | Accepted |
| [ADR-008](ADR-008-test-environment-docker-compose.md) | Ambiente de testes com Docker Compose dedicado | Accepted |
| [ADR-009](ADR-009-pending-reference-retry.md) | Reprocessamento de referências pendentes | Accepted |
| [ADR-010](ADR-010-error-contract.md) | Contrato de erros: failureCode, status HTTP e FAILED | Accepted |
| [ADR-011](ADR-011-sqs-consumer.md) | Consumer SQS: classificação de erros, retry, DLQ e shutdown | Accepted |
| [ADR-012](ADR-012-outbox-throughput.md) | Vazão do OutboxPublisher (achado da carga do G7) | Accepted (passos 1 e 2 no G8) |
| [ADR-013](ADR-013-hot-wallet.md) | Hot wallet sob lock pessimista (achado da carga do G7) | Accepted |
| [ADR-014](ADR-014-single-settlement-per-bet.md) | Um resultado (WIN/LOSS) por BET (G8) | Accepted |

Template:

```markdown
# ADR-NNN: Título
## Status            Accepted | Proposed | Superseded | Rejected
## Context           (cite README §N)
## Decision
## Alternatives considered
## Consequences
## Risk
## Revisit conditions
## Evidence          (testes que provam)
## Confidence        Alta | Média | Baixa — por quê
```
