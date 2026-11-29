# ADR-013: Hot wallet sob lock pessimista

## Status
Accepted — aceita pelo arquiteto em 2026-11-28 21:40 BRT ("aprovo"). A decisão é manter o lock pessimista e registrar o limite; nada a implementar. No G8, o portão por wallet (ADR-001) tirou as esperas do pool, e o cenário B passou de 124 para 128,5 ops/s.

## Context
FACT README §8: a unidade de concorrência é a `walletId`, e a estratégia de lock é livre, desde que justificada. ADR-001, *Revisit conditions*: carga com hot wallets ou p99 de lock wait > 100 ms no teste de carga.

FACT `test/load/REPORT.md`, cenário B (3 instâncias, 1 wallet, 32 usuários virtuais):
- throughput de 124 ops/s;
- lock hold p99 ≤ 25 ms, com média implícita ≈ 8 ms;
- lock wait p50 ≤ 250 ms e p99 ≤ 500 ms;
- 0 `LOCK_TIMEOUT` e ledger consistente.

No cenário A (100 wallets), o lock wait p99 ficou em ≤ 100 ms.

## Decision
**Manter o lock pessimista** (ADR-001) e registrar o limite como limitação conhecida: uma wallet faz no máximo ≈ 1 / (tempo segurado) operações por segundo. É aceitável para wallet de jogador, cuja concorrência real é baixa, mas não para wallets "da casa" ou de jackpot. Se uma wallet assim entrar no escopo, a evolução é, em ordem:
1. **Reduzir o tempo segurado:** menos idas ao banco dentro do lock (INSERT de tx + ledger + outbox num único statement ou em `INSERT … SELECT`).
2. **Fast path de replay sem lock** (ADR-001 R4 a): só ajuda reenvios, não operações novas; o cenário B não teve replays.
3. **Sub-wallets ou saldo particionado** para wallets da casa: muda o modelo e exige uma ADR própria.

## Alternatives considered
- **Optimistic locking com retry:** numa hot wallet, os conflitos crescem com a concorrência e o retry complica o replay (ADR-001).
- **UPDATE atômico condicional:** o ledger precisa de `balance_before`, que exige ler sob lock de qualquer forma.

## Consequences
Nenhuma mudança agora. A limitação fica no `ARCHITECTURE.md` §16, com o número medido.

## Revisit conditions
Uma wallet que precise de mais de 100 ops/s, ou um `wallet_lock_timeouts_total` > 0 em produção.

## Evidence
`bun run test:load --scenario hot` (REPORT, cenário B).

## Confidence
Alta para o diagnóstico: os números de espera batem com a teoria de fila (32 × 8 ms ≈ 250 ms). Baixa para o ganho das evoluções, que não foram medidas.
