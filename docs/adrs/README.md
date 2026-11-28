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

Template:

```markdown
# ADR-NNN: Título
## Status            Accepted | Proposed | Superseded | Rejected
## Context           (cite README §N)
## Decision
## Alternatives considered
## Consequences
## Risks
## Revisit conditions
## Evidence          (testes que provam)
## Confidence        Alta | Média | Baixa — por quê
```
