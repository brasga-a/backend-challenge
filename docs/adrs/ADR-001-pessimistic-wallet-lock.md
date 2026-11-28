# ADR-001: Lock pessimista por wallet

## Status
Accepted

## Context
FACT README §8: unidade de concorrência é a `walletId`; ≥3 instâncias; cenário obrigatório 100.00 com duas BETs de 80.00. §5 restrições 6 e 7: sem lock global, sem read→calculate→update descontrolado. §13 concorrência 1: mesma aposta 50× em paralelo → um débito.

## Decision
Toda operação financeira executa, dentro de `em.transactional()`, `SELECT … FROM wallets WHERE id = $1 FOR UPDATE` (MikroORM `LockMode.PESSIMISTIC_WRITE`) **antes** de qualquer passo de idempotência e das regras — **inclusive o INSERT na inbox** e as buscas por key/externalId (ADR-004). `SET LOCAL lock_timeout = '2s'`, `statement_timeout = '5s'`. Cada transação financeira adquire **exatamente um** lock de wallet. Workers que tocam outras linhas (pending reference) travam a wallet **primeiro** na transação de processamento; a transação curta de *claim* do worker (`SKIP LOCKED` + lease) não trava wallet nem altera saldo.

Não há fast path de replay sem lock (R4 a): fica como evolução, a reavaliar com os números do `test:load`.

**Partição de rede (G8, R1 promovido; revisão B, G2).** `lock_timeout` e `statement_timeout` são do servidor e não disparam se os bytes param de chegar. Por isso a transação financeira também faz `SET LOCAL idle_in_transaction_session_timeout = '3s'` (o servidor encerra a sessão e solta o `FOR UPDATE`), e o driver tem `query_timeout = 12 s` (acima do `statement_timeout` de 10 s da outbox) e `keepAlive`. Quando o cliente desiste por `Query read timeout`, o socket é destruído para o pool não reaproveitar a conexão presa (`src/database/pg-connection-guard.ts`). O chamador recebe erro transitório (503 / retry).

**Portão por wallet (G8, R4 b parcial; revisão B, M1).** Antes de pegar conexão do pool, a transação financeira passa por um portão em memória por `walletId` (1 por wallet por instância): as demais esperam fora do pool, até o mesmo prazo do `lock_timeout`, e então recebem `LOCK_TIMEOUT`. O portão não é garantia de correção (o `FOR UPDATE` continua sendo); só impede que uma wallet disputada esgote o pool e derrube as outras. O `/health/ready` usa conexão própria, fora do pool.

## Alternatives considered
- **Optimistic (`version`) com retry limitado** — conflito constante em hot wallet e em 50 duplicatas paralelas; retry esgotado vira erro para o provedor.
- **UPDATE atômico condicional** (`balance = balance - x WHERE balance >= x`) — ótimo throughput, mas o ledger precisa de `balance_before` e a idempotência precisa ser checada sob a mesma exclusão; acaba exigindo lock de qualquer forma.
- **Advisory lock por wallet** (`pg_advisory_xact_lock(hash)`) — equivalente, mas colisão de hash e menos explícito que lock de linha.

## Consequences
- Duplicatas concorrentes serializam e viram replay sem retry.
- Wallets diferentes rodam em paralelo.
- Sem deadlock por ordem de aquisição.
- Throughput por wallet limitado à latência da transação.

## Risk

**R1. Transação "idle in transaction" segura o lock indefinidamente.** *Nível: Moderado.* *(Promovido à Decision no G8.)* `lock_timeout` e `statement_timeout` valem por statement. Se o processo travar entre dois statements com a transação aberta (event loop bloqueado, GC, `await` lento), o lock da wallet fica preso e nenhum dos dois timeouts dispara.

*Suggest*: adicionar `SET LOCAL idle_in_transaction_session_timeout = '3s'` junto aos outros timeouts (no PostgreSQL 17+, `transaction_timeout` limita a transação inteira). A transação abandonada sofre rollback e o chamador recebe erro transitório.

**R2. A condição de revisão só é parcialmente observável.** *Nível: Baixo.* O `design/03` já define `wallet_lock_wait_seconds` (duração do `SELECT … FOR UPDATE`), que cobre "conflitos de lock" do README §12 junto com `wallet_lock_timeouts_total`. Falta medir quanto tempo o lock fica preso.

*Suggest*: adicionar `wallet_lock_hold_seconds` (do lock até o commit), ligar `log_lock_waits = on` no PostgreSQL e reportar o p99 de ambos no `test:load`.

**R3. "Sem I/O externo dentro da transação" (INV-C04) depende só de revisão de código.** *Nível: Moderado.* Uma chamada SQS/HTTP introduzida por engano estende o tempo de lock sem que nenhum teste falhe.

*Suggest*: tornar a garantia estrutural: o callback de `em.transactional()` recebe apenas repositórios (nenhum port de rede) e um teste de arquitetura, no estilo de `scripts/check-domain-purity.ts`, falha se o use case financeiro importar cliente SQS/HTTP. Complementar com alerta em `wallet_lock_hold_seconds`.

**R4. Esgotamento do pool de conexões por espera de lock.** *Nível: Grave.* Duplicatas concorrentes (ex.: 50 cópias da mesma BET) esperam no `FOR UPDATE` segurando, cada uma, uma conexão do pool. Uma única wallet quente pode esgotar o pool e bloquear wallets não relacionadas, anulando na prática o "sem lock global".

*Suggest*: (a) fast path de replay antes do lock: leitura simples por `(providerId, idempotencyKey)`; se a tx existir, estiver em estado terminal e o `payload_hash` bater, devolver replay sem lock (seguro porque estado terminal é imutável, INV-S01). Tx inexistente ou não terminal segue o fluxo normal com lock. (b) Pools separados (bulkhead) para HTTP, consumer SQS e workers.

**R5. Tempestade de retry após lock timeout.** *Nível: Moderado.* Estouro de `lock_timeout` vira 503 / retry do SQS; se todos os clientes reenviarem ao mesmo tempo, a fila no lock se recompõe e os timeouts se repetem.

*Suggest*: backoff exponencial com jitter no consumer (`ChangeMessageVisibility`) e header `Retry-After` no 503 da API.

**R6. Hot wallet (casa/jackpot) serializa todo o throughput.** *Nível: Baixo.* Throughput ≈ 1 / latência da transação; uma wallet de alto volume vira gargalo do sistema.

*Suggest*: ao disparar a condição de revisão (medida via R2): (a) single writer por wallet, roteando o tráfego da hot wallet pela fila com `MessageGroupId = walletId`; (b) encurtar a seção crítica com `UPDATE … SET balance = balance - $x WHERE id = $1 AND balance >= $x RETURNING balance`, derivando `balance_before = balance + x`; (c) sub-wallets (baldes) para wallets predominantemente de crédito; (d) agregação de créditos em lote. Todas trocam simplicidade de prova ou consistência imediata por throughput; registrar a escolha em nova ADR.

## Revisit conditions
Carga com hot wallets (ex.: wallet de casa/jackpot) ou p99 de lock wait > 100 ms no teste de carga.

## Evidence
Testes de concorrência 1, 2, 3, 4 (`gates/` G3/G4); constraints `ck balance >= 0`, `uq_ledger_wallet_version`.

## Confidence
Alta — padrão consolidado em sistemas de wallet; prova de correção simples.
