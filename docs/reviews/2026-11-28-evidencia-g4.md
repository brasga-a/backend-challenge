# Evidência do G4 (mensageria e falhas)

> Branch `g4-messaging`. Executado em 2026-11-28 no container de nuvem (Bun 1.4.4, PostgreSQL 16 e LocalStack 4.14.0 do `docker-compose.test.yml`), a partir do banco zerado. Plano: [`docs/plans/2026-11-28-plano-g4.md`](../plans/2026-11-28-plano-g4.md) (D1–D12 aprovados).

## Comandos (fish)

```fish
docker compose -f docker-compose.test.yml down -v
docker compose -f docker-compose.test.yml up -d --wait
bun run migration:up; and bun run test:schema
bun run test:unit; and bun run test:integration; and bun run test:concurrency
bun run typecheck; and bun run typecheck:tests; and bun run check:domain-purity
```

## Saída

```
== migration:up
migrate up: Migration0001Initial, Migration0002ResultBalanceCurrency
== test:schema
SCHEMA CHECK: ALL PASSED
== test:unit
 341 pass
 0 fail
Ran 341 tests across 19 files. [1238.00ms]
== test:integration
 75 pass
 0 fail
Ran 75 tests across 19 files. [137.31s]
== test:concurrency
C8: aplicadas antes do crash: 5 de 60; outbox pendente: 16
C6: publicados por processo: 110 e 110
C4: mensagens consumidas por instância: 10, 10, 10
 9 pass
 0 fail
Ran 9 tests across 8 files. [33.14s]
== typecheck / typecheck:tests
$ tsc --noEmit -p tsconfig.json
$ tsc --noEmit -p tsconfig.test.json
== check:domain-purity
domain purity: OK (17 files)
EXIT=0
```

## O que cada critério prova

| Critério (handoff / roadmap) | Prova |
|---|---|
| Consumer chama o mesmo use case; inbox na mesma tx, depois do lock; ack pós-commit (G4.1) | `consumer-inbox.test.ts` (4): fila → PROCESSED + inbox `processed_at`; mesmo `messageId` reentregue → replay; `messageId` novo → replay pela tx; HTTP e fila → uma tx |
| Classificação de erro, limite, DLQ (G4.2) | unit `consumer-outcome.test.ts` (tabela da ADR-011 + D2); `consumer-errors.test.ts` (8): JSON inválido, OPENING, `amount` number, conflito por payload e por key (saldo intacto), FAILED → DLQ e reentrega = replay de FAILED, WALLET_NOT_FOUND → ack + warn, transitório → 5 recebimentos → DLQ do redrive, falha no envio à DLQ → não apaga |
| Shutdown gracioso (G4.3) | `shutdown.test.ts` (2): conclui dentro da carência; carência esgotada → visibilidade 0 e outra instância aplica uma vez |
| OutboxPublisher com SKIP LOCKED (G4.4) | unit `outbox-publisher.test.ts` (6, fake SQS: sucesso parcial, exceção ambígua); `outbox-publisher.test.ts` (2): envelope v1, `published_at` só do confirmado, fila apagada → `attempts`/`last_error` |
| PendingReferenceWorker (G4.5) | `pending-worker.test.ts` (3) e `pending-lease.test.ts` (2): REFUND antes da BET, reagendamento sem evento, TTL → `REFERENCE_NOT_FOUND`, lease vencido → um único processamento, irmãs na ordem |
| Flags de boot | `boot-flags.test.ts` (3) |
| Fault injection só em `NODE_ENV=test` (G4.6) | `fault-injection.test.ts` (crash após publicar → mesmo `eventId` republicado); C5; unit `env-schema-g4.test.ts` e o `refine` do G1 |
| Integração cruzada (G4.7) | `messaging-flows.test.ts` (6): redelivery concorrente, retry → sucesso, 2 publishers, restart, reversão paralela HTTP ∥ fila (INV-F09) com e sem a BET |
| C4–C8 (G4.8) | `test/concurrency/c4…c8`: todos terminam em `assertLedgerConsistent` |

## Conferências de código

- `src/**/domain/**`, `src/shared/**` e os arquivos do G2 em `test/unit/` sem alteração: `git diff --stat 815df5d -- 'src/**/domain/**' src/shared …` vazio.
- SQS só em `messaging/infrastructure/` (consumer e publisher), `infrastructure/sqs/` e no health; nenhuma chamada dentro de `runner.financial` (INV-C04). Só o `OutboxPublisher` publica eventos (INV-M01).
- Suíte do G3 sem mudança e verde (C1–C3 continuam no `test:concurrency`).

## Notas para o arquiteto

- **Métricas (D1):** os ganchos existem (`observer` do use case e logs `consumer.*`, `outbox.*`, `pending_worker.*`); o C5 prova a duplicata pelo banco, pelo `replay: true` do ack e pela linha do gancho `inbox_duplicates_total`. A métrica entra no G6.
- **Dedup do FIFO:** os testes de reentrega e de publicação dupla furam a deduplicação de 5 min do SQS (dedupId diferente) ou provam pelo log do publisher (D7), porque a fila sozinha esconderia o bug.
- **Grupo FIFO em backoff:** uma mensagem em retry segura as seguintes da mesma wallet até o redrive (no máximo 5 recebimentos, teto de 60 s). É o comportamento esperado do FIFO.
