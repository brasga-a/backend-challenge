# ADR-012: Vazão do OutboxPublisher

## Status
Accepted — aceita pelo arquiteto em 2026-11-28 21:40 BRT ("aprovo"). Passos 1 e 2 implementados no G8. A *Revisit condition* disparou (lag máx. 29–35 s sob carga depois de 1 e 2) e o passo 3 foi implementado no G9 a pedido do arquiteto ("Sim e faça o opcional").

## Context
FACT README §11: um worker publica os eventos pendentes, com publishers concorrentes, sem perder nem duplicar indefinidamente. ADR-005, *Revisit conditions*: `outbox_lag_seconds` p95 > 5 s no teste de carga.

FACT `test/load/REPORT.md` (commit `53d712c`):
- a drenagem foi de 41 eventos/s com 1 instância e de 116 a 136 com 3, cerca de 40 por instância;
- a escrita foi de ≈ 670 a 780 eventos/s (2,2 eventos por operação);
- o lag máximo foi de 351 s (3 instâncias) e 783 s (1 instância);
- todos os eventos foram publicados depois, e nenhum antes do commit.

FACT `src/modules/messaging/infrastructure/outbox.publisher.ts`: `PollingLoop` com `busyDelayMs = 200` mesmo quando o lote vem cheio, e `OUTBOX_BATCH_SIZE = 10` (`outbox-publishing.ts`).

FACT `EXPLAIN` com 16 442 pendentes: o claim lê todas as pendentes pelo `ix_outbox_due (next_attempt_at, occurred_at)` e ordena em disco (`external merge`, 13 MB), 29 ms por lote de 10. O custo cresce com o backlog.

## Decision
Em ordem de custo e risco, cada passo medido de novo com `bun run test:load`:
1. **Sem espera com lote cheio:** `busyDelayMs = 0` quando o lote veio com 10 linhas **e todas foram publicadas**; espera de 200 ms quando veio incompleto ou com falha (com o SQS fora, não varre o backlog marcando tentativas). `PollingLoop` aceita `'more'` do `tick`. Não muda nenhuma garantia: cada lote continua numa transação curta com `SKIP LOCKED`.
2. **Índice parcial** `CREATE INDEX ix_outbox_pending ON outbox_messages (occurred_at) WHERE published_at IS NULL` (migration **0004** com `down()`, porque a 0003 já é do G8; ADR-005 R7), para o `ORDER BY occurred_at LIMIT 10` ler 10 linhas em vez do backlog inteiro.
3. **Mais vazão por instância:** 2 a 4 lotes concorrentes por instância (o `SKIP LOCKED` já garante que não pegam as mesmas linhas), com o pool do publisher ajustado e a conta `instâncias × pool < max_connections` refeita. **G9:** 3 laços (`OutboxPublisher` com `lanes: 3`), pool do publisher 4; por instância 10 + 4 + 2 (health) = 16, com 3 instâncias 48 contra `max_connections` 100. A ordem entre laços é aproximada, como entre instâncias (ADR-005 R2): consumidores usam `walletVersion` e `eventId`.

## Alternatives considered
- **Lease (`locked_until`) com publicação fora da transação** (ADR-005, alternativa): tira a conexão do I/O, mas acrescenta estado e outro caminho de recuperação. Fica para depois dos passos 1 e 2.
- **Aumentar só o lote** (SQS aceita até 10 por `SendMessageBatch`): exigiria várias chamadas por transação, com transação mais longa.
- **Não mudar e documentar:** aceitável para o desafio, porque a garantia do README §11 se mantém, mas o lag de minutos fica fora do que um consumidor de eventos espera.

## Consequences
Passo 1: vazão limitada pelo claim + `SendMessageBatch` (estimativa de 3 a 5× sem o atraso de 200 ms). Passo 2: claim em tempo constante, mas uma migration nova. Passo 3: mais conexões por instância.

## Revisit conditions
Lag p95 > 5 s de novo depois dos passos 1 e 2.

## Evidence
`bun run test:load --scenario all` com lag máximo < 5 s e as mesmas validações (ledger, reconciliação, 0 409); C6 e C8 verdes; `EXPLAIN` do claim com `Index Scan using ix_outbox_pending`.

## Confidence
Média: a causa (atraso de 200 ms por ciclo) bate com os números de 1 e 3 instâncias, mas a vazão depois da correção só se sabe medindo.
