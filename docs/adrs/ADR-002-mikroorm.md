# ADR-002: MikroORM com EntitySchema

## Status
Accepted

## Context
FACT README §4: MikroORM preferencial, TypeORM aceito, Prisma fora. §6.1: domínio não depende de tipos do ORM nem de decorators NestJS. §6.0: reidratação via `rehydrate`.

## Decision
MikroORM (`@mikro-orm/postgresql`) com **`EntitySchema`** definido na camada `infrastructure` — classes de domínio ficam puras. Repositórios mapeiam linha ↔ domínio explicitamente (`toDomain` usa `rehydrate`; `toRow` lê getters).

- **`EntitySchema` sobre tipos de linha** da infraestrutura (`WalletRow`, `WagerTransactionRow`…), nunca sobre classes de `domain/` (R4).
- **`Money` em duas colunas string**: `*_amount` como `string` com `columnType: 'numeric(20,2)'` e `currency` como `string`; `toDomain` monta `Money.fromStored(amount, currency)`, `toRow` usa `money.toJSON().amount`. Nenhum `Type` customizado, `'decimal'` em modo `number`, `'float'` ou `setTypeParser` (R6).
- **Um `em.fork()` por operação**, `allowGlobalContext: false` (R1). O repositório recebe o `em` do callback de `em.transactional(async (em) => …)`, nunca o EM injetado (R7).
- **Lock** como **primeira** leitura do fork: `em.findOne(..., { lockMode: PESSIMISTIC_WRITE, refresh: true })` ou `em.execute('SELECT … FOR UPDATE')` + `rehydrate` (R2).
- **Sem `version: true`**: o repositório faz `UPDATE wallets … WHERE id = ? AND version = ?` explícito e exige `affectedRows === 1` (R3).
- Ledger, inbox e outbox inseridos com `em.insert`/`insertMany`; um único flush no fim do callback (R5).
- Retry de `23505` fora do `transactional`, em fork novo, decidido por `code` + nome da constraint (R8, ADR-004).
- **Sem SchemaGenerator**: migrations só com `--blank`; `Migration0001Initial` executa os `.sql` inteiros; scripts `bun run migration:up|down` chamam `orm.getMigrator()` programaticamente, `discovery` explícito (R9, R10).

## Alternatives considered
- **Decorators nas classes de domínio** — mais curto, viola §6.1.
- **TypeORM** — aceito, mas sem Unit of Work explícito; preferência do avaliador é MikroORM.
- **SQL puro (`pg`)** — controle total, mas foge do requisito de ORM.

## Consequences
Mais código de mapeamento; domínio 100% testável sem banco.

## Risk

**R1. Identity Map servindo entidade velha.** Nível: **grave**. Um `EntityManager` compartilhado (o global, ou um fork de vida longa num worker) devolve a wallet já carregada sem reler o banco, e o saldo usado na decisão não é o saldo travado.

*Suggest*: um `em.fork()` por operação (HTTP, mensagem SQS, item do `PendingReferenceWorker`, lote do `OutboxPublisher`), nunca o global. Configurar `allowGlobalContext: false` para que qualquer uso do EM global lance erro em vez de funcionar silenciosamente. Consumer e workers rodam fora do `RequestContext` do Nest, então precisam abrir o fork explicitamente (`em.fork()` ou `@CreateRequestContext()`).

**R2. Lock sem releitura.** Nível: **grave**. Se a wallet já está no Identity Map do fork quando o `findOne(..., { lockMode: PESSIMISTIC_WRITE })` roda, o `FOR UPDATE` é emitido mas o MikroORM pode manter os valores antigos da entidade em memória (não sobrescreve entidade já gerenciada sem `refresh`). O lock fica correto e o saldo lido fica errado, o que quebra INV-C01.

*Suggest*: o lock da wallet é sempre a **primeira** leitura do fork (ADR-001) e usa `refresh: true`; ou o repositório faz `em.execute('SELECT … FOR UPDATE')` e reidrata via `rehydrate`, sem depender do Identity Map. Teste de concorrência C2 cobre o caso: duas transações na mesma wallet, a segunda precisa enxergar o saldo commitado pela primeira.

**R3. `version` do MikroORM conflita com a regra de versão da wallet.** Nível: **moderado**. A propriedade `version: true` (optimistic lock do ORM) incrementa a versão a cada flush que altera a entidade, enquanto INV-F14 exige incremento só quando o saldo muda, e `uq_ledger_wallet_version` depende desse número. Sem ela, o UoW gera `UPDATE … WHERE id = ?` sem a verificação `AND version = $expected` pedida no ARCHITECTURE §5.

*Suggest*: não usar `version: true`. O repositório de wallet faz `UPDATE wallets SET balance_amount = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?` explícito (`nativeUpdate`/QueryBuilder) e exige `affectedRows === 1`; diferente disso lança `INTERNAL_INVARIANT_VIOLATION`. Teste unitário do repositório com versão divergente.

**R4. `EntitySchema` sobre as classes de domínio contorna `rehydrate`.** Nível: **moderado**. Se o schema apontar para `Wallet`/`WagerTransaction`, o MikroORM instancia via `Object.create` e atribui campos direto, sem passar por `rehydrate()` nem pelo construtor privado, e o change tracking observa campos internos (`_balance`) em vez dos getters. Qualquer mutação de domínio vira UPDATE implícito no flush.

*Suggest*: `EntitySchema` sobre **tipos de linha** próprios da infraestrutura (`WalletRow`, `WagerTransactionRow`…), nunca sobre classes de domínio. `toDomain` é o único caminho de reidratação (via `rehydrate`) e `toRow` o único de escrita. Adicionar ao `check-domain-purity` (ou a um teste) a verificação de que nenhum `EntitySchema` referencia `class:` de `domain/`.

**R5. Flush implícito grava o que não devia.** Nível: **moderado**. O UoW grava tudo que estiver gerenciado e sujo no fork. Uma linha de ledger ou de transação terminal marcada como alterada por engano gera `UPDATE`, que os triggers `forbid_mutation`/`forbid_terminal_change` derrubam, e a operação inteira falha (incluindo REJECTED que deveria ser persistido).

*Suggest*: ledger, inbox e outbox são inseridos com `em.insert`/`insertMany` (sem ficar gerenciados) ou mapeados como entidades somente leitura (`readonly: true` no schema, se a versão do MikroORM usada suportar). Um único ponto de flush, no fim do callback do `em.transactional()`. Teste de integração: caminho REJECTED não altera `wallets` nem `wallet_ledger_entries`.

**R6. `Money` perdendo precisão no mapeamento.** Nível: **grave**. Um `Type` customizado do MikroORM mapeia **uma** coluna, mas `Money` ocupa duas (`*_amount`, `currency`). A saída mais fácil (`type: 'decimal'` com modo `number`, `'float'`, ou um `pg.types.setTypeParser(1700, parseFloat)` global) converte `numeric` para `number` e viola INV-F01, eliminatório no README §14. Agregados do reconciliador (`SUM`) via `em.execute` também chegam crus.

*Suggest*: mapear `*_amount` como `string` com `columnType: 'numeric(20,2)'` e `currency` como `string`; o repositório monta `Money.fromStored(amount, currency)` no `toDomain` e usa `money.toProps().amount` no `toRow` (ou usar `Embeddable` com as duas colunas). Estender o grep do CI para `src/**/infrastructure/**`: proibir `'float'`, `'double'`, `DecimalType('number')`, `setTypeParser` e `Number(` em mapeamentos de dinheiro. Teste de round-trip com `"9999999999999999.99"` e com `SUM` do ledger.

**R7. `SET LOCAL` e SQL explícito fora da transação.** Nível: **grave**. `em.execute` chamado no EM errado (global, ou o fork externo em vez do `em` recebido no callback) roda em outra conexão do pool, em autocommit: `SET LOCAL lock_timeout` não tem efeito e o `FOR UPDATE` não segura nada.

*Suggest*: o repositório recebe sempre o `em` do callback de `em.transactional(async (em) => …)` (via porta `UnitOfWork`/contexto da transação), nunca injeta o EM por DI. Teste de integração que segura o lock de uma wallet em outra conexão e verifica `LOCK_TIMEOUT` em ~2 s, mapeado para 503/retry.

**R8. Retry de `23505` reutilizando um fork contaminado.** Nível: **moderado**. A violação de unique só aparece no flush/commit, a transação Postgres já está abortada (`25P02`) e o fork guarda entidades de uma tentativa que não existiu. Reexecutar no mesmo fork (design §01 pede "reexecutar uma vez") produz erro ou estado fantasma.

*Suggest*: o retry acontece **fora** do `em.transactional()`, com um fork novo. Um tradutor de erros na infraestrutura usa `code` (`23505`, `55P03`, `57014`, `40P01`) e o **nome da constraint** (`uq_tx_provider_key`, `uq_tx_provider_external`, `uq_tx_single_reversal`) para decidir entre replay, conflito, `ALREADY_REVERSED` ou transitório, sem depender de texto da mensagem nem só da classe de exceção do MikroORM (nem todo SQLSTATE tem exceção específica).

**R9. Gerador de schema do MikroORM divergindo do SQL validado.** Nível: **grave**. `schema:update`, `schema:create` ou `migration:create` com diff automático geram o schema a partir dos `EntitySchema`, que não conhecem triggers, índices parciais (`uq_tx_single_reversal`), CHECKs, enums nem a FK composta. Testes rodando sobre um schema gerado passam sem as redes de segurança, e uma migration gerada pode até removê-las.

*Suggest*: proibir o SchemaGenerator (nenhum script `schema:*`, `ensureIndexes: false`); migrations só com `migration:create --blank`. `Migration0001Initial` executa os arquivos `.sql` inteiros num único `this.execute` (evita quebrar funções `$$ … $$` ao dividir por `;`). Testes de integração sobem o banco **só** por `migration:up` e rodam `test:schema`; o gate inclui `down` até zero e `up` de novo.

**R10. CLI e discovery do MikroORM sob Bun.** Nível: **baixo**. O CLI `mikro-orm` e o carregamento de config em TypeScript assumem Node (`ts-node`/`tsx`); sob Bun podem falhar ou carregar config diferente da aplicação.

*Suggest*: não depender do CLI. Scripts `bun run migration:up|down` chamam `orm.getMigrator()` programaticamente com o mesmo `mikro-orm.config.ts` da aplicação; `discovery` lista os `EntitySchema` explicitamente (sem glob/reflection). Fixar versões de `@mikro-orm/*` e rodar migrations no CI.

**R11. Esgotamento de conexões.** Nível: **moderado**. N instâncias × (HTTP + consumer + 2 workers), com o `OutboxPublisher` segurando transação durante a chamada ao SQS, somam conexões além do `max_connections` do Postgres; fila no pool vira latência e lock timeouts em cascata.

*Suggest*: `pool.max` explícito por instância e calculado no README (`instâncias × pool.max < max_connections − folga`), `acquireTimeoutMillis` curto mapeado para `TRANSIENT_UNAVAILABLE`, e métrica de conexões em uso/espera no `/metrics`. Teste de carga com 3 instâncias reportando lock timeouts.

## Revisit conditions
Mapeamento ficar mais caro que o ganho (não esperado no escopo).

## Evidence
Testes unitários de domínio sem imports de ORM; teste de integração de round-trip `Money`.

## Confidence
Alta.
