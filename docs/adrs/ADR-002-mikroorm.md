# ADR-002: MikroORM com EntitySchema

## Status
Accepted

## Context
FACT README §4: MikroORM preferencial, TypeORM aceito, Prisma fora. §6.1: domínio não depende de tipos do ORM nem de decorators NestJS. §6.0: reidratação via `rehydrate`.

## Decision
MikroORM (`@mikro-orm/postgresql`) com **`EntitySchema`** definido na camada `infrastructure` — classes de domínio ficam puras. Repositórios mapeiam linha ↔ domínio explicitamente (`toDomain` usa `rehydrate`; `toRow` lê getters). `Money` mapeado como duas colunas (`*_amount numeric(20,2)`, `currency char(3)`) com custom `Type` que converte string ↔ `Money` sem passar por `number`. Transações via `em.transactional()`; lock via `em.findOne(..., { lockMode: LockMode.PESSIMISTIC_WRITE })` ou `em.execute` quando o SQL precisar ser explícito. Migrations com `@mikro-orm/migrations`, `up` e `down`.

## Alternatives considered
- **Decorators nas classes de domínio** — mais curto, viola §6.1.
- **TypeORM** — aceito, mas sem Unit of Work explícito; preferência do avaliador é MikroORM.
- **SQL puro (`pg`)** — controle total, mas foge do requisito de ORM.

## Consequences
Mais código de mapeamento; domínio 100% testável sem banco.

## Risks
Identity Map pode servir entidade velha entre transações → **um `EntityManager` fork por operação** (`em.fork()`), nunca o global.

## Revisit conditions
Mapeamento ficar mais caro que o ganho (não esperado no escopo).

## Evidence
Testes unitários de domínio sem imports de ORM; teste de integração de round-trip `Money`.

## Confidence
Alta.
