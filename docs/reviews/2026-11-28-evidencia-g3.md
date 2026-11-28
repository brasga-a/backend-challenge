# Evidência do G3 (persistência + HTTP)

> Branch `g3-persistence`. Executado em 2026-11-28 no container de nuvem (Bun 1.4.4, PostgreSQL 16 e LocalStack do `docker-compose.test.yml`), a partir do banco zerado. Plano: [`docs/plans/2026-11-28-plano-g3.md`](../plans/2026-11-28-plano-g3.md).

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
== compose down -v / up
 Network wagering-test_default Removed 
 Container wagering-test-localstack-1 Healthy 
== migration:up
executadas: [Migration0001Initial, Migration0002ResultBalanceCurrency] · pendentes: []
== test:schema
SCHEMA CHECK: ALL PASSED
== test:unit
 298 pass
 0 fail
Ran 298 tests across 14 files. [1226.00ms]
== test:integration
 44 pass
 0 fail
Ran 44 tests across 10 files. [9.72s]
== test:concurrency
C3(a): 200 operações, 0 reenvios após 503 (pool) com a mesma key
 4 pass
 0 fail
Ran 4 tests across 3 files. [4.82s]
== typecheck
$ tsc --noEmit -p tsconfig.json
$ tsc --noEmit -p tsconfig.test.json
== check:domain-purity
domain purity: OK (17 files)
```

## Matriz de mutações do G2

`muts.py` + `mut.py` (`docs/reviews/2026-11-28-mutacoes/`) numa cópia do repo: **69 mutações, 66 mortas, 3 sobreviventes**, exatamente os 3 equivalentes já registrados na análise do G2:

```
W4	SURVIVED	0	credit: remove currency check
W5	SURVIVED	0	debit: remove currency check
L2	SURVIVED	0	ledger: drop balanceAfter currency check
```

## Concorrência

| Caso | Arquivo | Resultado |
|---|---|---|
| C1: mesma BET 50× | `test/concurrency/c1-same-bet.test.ts` | 1 × 201, 49 × 200 com `idempotentReplay: true`, mesmo `transactionId` e saldo 975.00; 1 DEBIT; versão 2 |
| C2: 100.00 e 2× BET 80.00 | `test/concurrency/c2-insufficient-funds.test.ts` | 5 rodadas: 1 PROCESSED + 1 REJECTED `INSUFFICIENT_FUNDS`, saldo 20.00, 1 DEBIT |
| C3a: 20 wallets × 10 ops | `test/concurrency/c3-no-global-lock.test.ts` | todas aplicadas uma vez; cada wallet em 95.00 e versão 11 |
| C3b: wallet A presa | idem | as 5 operações em B terminam em menos de 1,5 s com A ainda esperando; depois de soltar A, ela aplica |

Todos terminam em `assertLedgerConsistent`.

## Pontos para o arquiteto

1. **Pool × rajada (ADR-001 R4, ADR-002 R11).** Com `pool.max = 10` e `acquireTimeoutMillis = 1500` (G1), 200 requests simultâneos no C3a às vezes recebem 503 `TRANSIENT_UNAVAILABLE` por espera de conexão (vi de 0 a 13 em 6 execuções). Isso segue o contrato (ADR-010: pool → 503, retryable). O teste reenvia com a **mesma** key depois do `Retry-After`, como um provedor faria, e exige que cada operação tenha sido aplicada exatamente uma vez. Dimensionar o pool ou adotar o fast path de replay é decisão em aberto, fora do G3.
2. **Código do 404.** A taxonomia da ADR-010 §1 não tem código para "recurso não encontrado". As consultas usam `NOT_FOUND` (já em `src/application/errors.ts`). Falha inesperada sem classificação sai como 500 `INTERNAL_INVARIANT_VIOLATION`, para não inventar código novo.
3. **Corpo do 500 FAILED.** ADR-010 §2 diz "envelope de erro + `transactionId`". Implementado como `{ error: {...}, transactionId, idempotentReplay }`, com `transactionId` fora do `error`.
4. **ADR-004 R5 (normalização de UUID/Unicode)** continua só como *Suggest*. Um `walletId` em maiúsculas é aceito pelo zod e vira `PLAYER_WALLET_MISMATCH` persistido. Não mexi.
