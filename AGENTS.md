# AGENTS.md — Regras para agentes de código

Você implementa; as decisões já foram tomadas pelo arquiteto. Leia antes de escrever código:

1. [`docs/gates/handoff.md`](docs/gates/handoff.md) — **o único escopo autorizado agora**
2. [`docs/invariantes/README.md`](docs/invariantes/README.md)
3. ADRs em [`docs/adrs/`](docs/adrs/) relevantes à fatia
4. [`docs/spec/`](docs/spec/) e [`docs/design/`](docs/design/) citados no handoff

Ordem de autoridade em conflito: ADR Accepted > invariantes > README.md (enunciado) > spec/design > gates > proposals. Ver [`docs/README.md`](docs/README.md).

## Proibido (eliminatório no desafio)

- `number`, `parseFloat`, `Number()`, `toFixed` com dinheiro. Use `Money`.
- Idempotência ou deduplicação em memória (Map, Set, cache) como garantia.
- Publicar no SQS de dentro da transação financeira ou antes do commit. Só o `OutboxPublisher` publica eventos.
- `UPDATE`/`DELETE` em `wallet_ledger_entries`.
- Lock global; saldo via read→calculate→update sem `FOR UPDATE`.
- I/O externo (HTTP, SQS) dentro de `em.transactional()` financeiro.
- Mockar PostgreSQL ou SQS fora de `test/unit/`.
- Imports de `@nestjs/*`, `@mikro-orm/*`, `pg`, `@aws-sdk/*` em qualquer pasta `domain/`.
- Usar o `EntityManager` global; sempre `em.fork()` por operação.

## Obrigatório

- TypeScript estrito, sem `any` implícito, sem `!` não justificado.
- Construtor `private` + factories `create`/`from`/`rehydrate` no domínio.
- Toda constraint de `docs/spec/02-database.md` na migration, com `down()`.
- Todo teste de integração/concorrência termina em `assertLedgerConsistent`.
- Marcado como **OPEN** na documentação → não implemente; pergunte.
- Ambiguidade não coberta pelos docs → pare e pergunte ao arquiteto; não invente regra de negócio.
- Ao terminar uma fatia: rode a evidência do gate e reporte a saída.

## Comandos

```
docker compose up -d --wait
bun install
bun run migration:up
bun run test:unit | test:integration | test:concurrency | test:load
```
