# ADR-005: Transactional outbox com FOR UPDATE SKIP LOCKED

## Status
Accepted

## Context
FACT README §5.4: não publicar antes do commit (eliminatório). §11: atomicidade entre tx, saldo, ledger, inbox e evento; múltiplos publishers sem perder nem duplicar indefinidamente; cenário commit → crash → outra instância publica → duplicata segura.

## Decision
Eventos gravados em `outbox_messages` na transação financeira. `OutboxPublisher` roda em toda instância, num pool pequeno e dedicado:

1. Transação curta com `SET LOCAL statement_timeout = '10s'` e `idle_in_transaction_session_timeout = '10s'`: `SELECT … WHERE published_at IS NULL AND next_attempt_at <= now() ORDER BY occurred_at LIMIT 10 FOR UPDATE SKIP LOCKED`.
2. **Uma** chamada `SendMessageBatch` (≤ 10 entradas) para `wagering-events.fifo`, `MessageGroupId = aggregateId`, `MessageDeduplicationId = eventId`. Cliente SQS do publisher com `maxAttempts = 1` e `requestTimeout = 5 s` (o backoff da outbox é o retry).
3. **Resultado por entrada**: `Successful` → `published_at = now()`; `Failed` → `scheduleRetry()` com `Code`/`Message` em `last_error`. Exceção na chamada (timeout, rede) → todas as linhas do lote em `scheduleRetry()`: resultado ambíguo, republicado com o mesmo `eventId`.
4. Commit.

Backoff: `attempts++`, `next_attempt_at` exponencial até 5 min. Sem limite de tentativas nem coluna `failed_at` neste escopo: evento venenoso fica visível em `outbox_lag_seconds` e `outbox_publish_failures_total` (limitação, ARCHITECTURE §16). Ordem por agregado é **aproximada** (`occurred_at`); consumidores usam `walletVersion` (em `WalletBalanceChanged`) e deduplicam por `eventId`.

Riscos promovidos: R1 (batch/conexão), R3 (falha parcial). Os demais ficam como evolução.

## Alternatives considered
- **Lease (`locked_until`) e publicação fora da transação** — não segura conexão durante I/O; mais estado. Evolução se o lag crescer.
- **LISTEN/NOTIFY para baixa latência** — otimização, não substitui polling.
- **CDC (Debezium)** — infra pesada para o escopo.

## Consequences
Entrega at-least-once com ordem aproximada por `occurred_at`; consumidores deduplicam por `eventId`.

## Risk

**R1. Conexão e transação presas durante a chamada ao SQS.** Com `LIMIT 50` e `SendMessageBatch` limitado a 10 entradas, um ciclo faz até 5 chamadas de rede dentro da mesma transação; com o retry padrão do SDK (3 tentativas) e timeout de 5 s, o pior caso passa de 1 min com conexão ocupada e locks mantidos. Com 3 instâncias e o SQS lento, isso consome o pool e atrasa o fluxo financeiro que divide o mesmo banco.

*Nível*: moderado

*Suggest*: reduzir o lote para 10 (uma chamada por transação), configurar o cliente SQS do publisher com `maxAttempts = 1` (o backoff da própria outbox já é o retry) e `requestTimeout` de 5 s, definir `SET LOCAL statement_timeout` e `idle_in_transaction_session_timeout` (ex.: 10 s) na transação do publisher e usar um pool pequeno e dedicado para ele. Se `outbox_lag_seconds` p95 passar de 5 s, migrar para a alternativa de lease (`locked_until`) com publicação fora da transação.

**R2. Ordem por agregado quebrada entre publishers.** `SKIP LOCKED` faz o publisher B pular o evento 1 de um agregado travado pelo publisher A e pegar o evento 2 do mesmo agregado; B pode publicar antes de A, e o FIFO (`MessageGroupId = aggregateId`) preserva a ordem de envio, não a de `occurred_at`. O mesmo acontece quando o evento 1 falha e entra em backoff enquanto o evento 2 é publicado. Além disso, `occurred_at` e o `next_attempt_at` inicial vêm do relógio da aplicação, e instâncias com relógios diferentes geram ordem errada ou atraso artificial frente ao `now()` do banco.

*Nível*: moderado

*Suggest*: publicar só a cabeça de cada agregado, adicionando ao `SELECT` um `NOT EXISTS (SELECT 1 FROM outbox_messages o2 WHERE o2.aggregate_id = o.aggregate_id AND o2.published_at IS NULL AND o2.seq < o.seq)`, para que um evento com falha bloqueie apenas os seguintes do mesmo agregado. Ordenar por uma coluna `seq bigint GENERATED ALWAYS AS IDENTITY` em vez de `occurred_at`, e gravar `next_attempt_at` com o default `now()` do banco. Cobrir com teste de integração: dois publishers, falha injetada no evento 1 de um agregado, e verificação de que o evento 2 não sai antes dele.

**R3. Falha parcial do `SendMessageBatch` marcada como sucesso.** A API responde HTTP 200 mesmo quando algumas entradas vêm em `Failed`; se o código tratar a resposta inteira como sucesso, essas linhas recebem `published_at` e o evento se perde, violando INV-M02. Se uma das 5 chamadas do lote lançar exceção e a transação inteira voltar, os eventos das chamadas anteriores já saíram e serão republicados.

*Nível*: grave

*Suggest*: tratar a resposta entrada por entrada: `Successful` recebe `published_at`, `Failed` recebe `scheduleRetry()` com o `Code`/`Message` em `last_error`. Capturar a exceção por chamada para não desfazer o que já foi confirmado. Teste unitário do publisher com um fake SQS que devolve sucesso parcial.

**R4. Duplicata fora da janela de deduplicação do SQS.** O `MessageDeduplicationId` só deduplica dentro de 5 minutos. Um crash entre publicar e commitar, ou um timeout em que o SQS aceitou a mensagem, faz a linha voltar com backoff que pode passar de 5 min; nesse caso a duplicata chega ao consumidor.

*Nível*: baixo

*Suggest*: manter como contrato explícito que consumidores de `wagering-events.fifo` deduplicam por `eventId` (já está em Consequences) e documentar isso em `spec/04-messaging.md` junto ao envelope. Na primeira nova tentativa depois de uma falha ambígua (timeout ou crash), usar o atraso mínimo para ficar dentro da janela de 5 min e registrar `outbox_duplicate_risk_total` quando a tentativa acontecer depois dela.

**R5. Evento venenoso retentado para sempre.** Não há limite de tentativas: um evento que nunca vai passar (payload acima de 256 KB, atributo inválido, fila apagada) volta a cada 5 min indefinidamente e, com a correção de ordem acima, bloqueia o agregado inteiro sem ninguém perceber.

*Nível*: moderado

*Suggest*: definir um máximo de tentativas (ex.: 20, cerca de 1 h com o backoff atual) e, ao esgotar, marcar a linha com `failed_at` (fora do índice de pendentes), incrementar `outbox_dead_letters_total` e alertar. Validar o tamanho do payload na criação do evento. Oferecer um script de operação para recolocar a linha em pendente depois da correção.

**R6. Crescimento sem limite da tabela.** Linhas publicadas nunca são removidas; a tabela e o índice parcial acumulam linhas mortas, o autovacuum fica mais caro e o `SELECT` do publisher degrada com o tempo.

*Nível*: baixo

*Suggest*: job de retenção que apaga em lotes (ex.: 1.000 por vez, com `SKIP LOCKED`) linhas com `published_at < now() - interval '7 days'`, ou particionar por mês e descartar partições antigas. Ajustar `autovacuum_vacuum_scale_factor` da tabela para um valor baixo.

**R7. Consulta do publisher e da métrica de lag sem índice adequado.** O índice `ix_outbox_due (next_attempt_at, occurred_at)` não entrega a ordem `ORDER BY occurred_at`; com backlog, o Postgres ordena todas as linhas vencidas antes do `LIMIT`. A gauge `outbox_lag_seconds` (`min(occurred_at)` sobre pendentes) também não usa esse índice de forma eficiente, e fica mais lenta justamente quando o lag cresce.

*Nível*: baixo

*Suggest*: criar um índice parcial na coluna de ordenação (`seq`, ou `occurred_at` enquanto ela existir) `WHERE published_at IS NULL` e verificar com `EXPLAIN` no teste de carga que o `SELECT … LIMIT` e o `min()` usam index scan. Calcular a gauge em intervalo próprio (ex.: 5 s), fora do loop de publicação.

## Revisit conditions
`outbox_lag_seconds` p95 > 5 s no teste de carga.

## Evidence
Integração: dois publishers sobre a mesma outbox (sem duplicidade de claim, C6); crash após commit e antes de publicar → outra instância publica (C8); `FAULT_INJECT=crash_after_publish_before_mark` → evento republicado com o mesmo `eventId` e um consumidor de teste que deduplica por `eventId` aplica uma vez (README §11, passo 5). Unit do publisher com fake SQS devolvendo sucesso parcial → só as entradas `Successful` recebem `published_at`.

## Confidence
Alta.
