# ADR-001: Lock pessimista por wallet

## Status
Accepted

## Context
FACT README §8: unidade de concorrência é a `walletId`; ≥3 instâncias; cenário obrigatório 100.00 com duas BETs de 80.00. §5 restrições 6 e 7: sem lock global, sem read→calculate→update descontrolado. §13 concorrência 1: mesma aposta 50× em paralelo → um débito.

## Decision
Toda operação financeira executa, dentro de `em.transactional()`, `SELECT … FROM wallets WHERE id = $1 FOR UPDATE` (MikroORM `LockMode.PESSIMISTIC_WRITE`) **antes** da consulta de idempotência e das regras. `SET LOCAL lock_timeout = '2s'`, `statement_timeout = '5s'`. Cada transação adquire **exatamente um** lock de wallet. Workers que tocam outras linhas (pending reference) travam a wallet **primeiro**.

## Alternatives considered
- **Optimistic (`version`) com retry limitado** — conflito constante em hot wallet e em 50 duplicatas paralelas; retry esgotado vira erro para o provedor.
- **UPDATE atômico condicional** (`balance = balance - x WHERE balance >= x`) — ótimo throughput, mas o ledger precisa de `balance_before` e a idempotência precisa ser checada sob a mesma exclusão; acaba exigindo lock de qualquer forma.
- **Advisory lock por wallet** (`pg_advisory_xact_lock(hash)`) — equivalente, mas colisão de hash e menos explícito que lock de linha.

## Consequences
- Duplicatas concorrentes serializam e viram replay sem retry.
- Wallets diferentes rodam em paralelo.
- Sem deadlock por ordem de aquisição.
- Throughput por wallet limitado à latência da transação.

## Risks
- Transação longa segura o lock → mitigado por timeouts e por nunca fazer I/O externo (SQS, HTTP) dentro da transação financeira.

## Revisit conditions
Carga com hot wallets (ex.: wallet de casa/jackpot) ou p99 de lock wait > 100 ms no teste de carga.

## Evidence
Testes de concorrência 1, 2, 3, 4 (`gates/` G3/G4); constraints `ck balance >= 0`, `uq_ledger_wallet_version`.

## Confidence
Alta — padrão consolidado em sistemas de wallet; prova de correção simples.
