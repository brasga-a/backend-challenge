# Análise da revisão de cobertura unitária do G2

Análise de `docs/reviews/2026-11-28-cobertura-unitaria-g2.md` contra o código de `g3-persistence` (`9827f4e`; `src/` e `test/unit/` idênticos a `origin/main` `23352ea`). Feita em 2026-11-28 por Claude, só leitura: nada foi alterado no checkout.

## Resumo em 30 segundos

- **A revisão procede.** Repeti o experimento de forma independente: **69 mutações, 35 mortas, 34 sobreviventes**. Das 34, 3 são mutantes equivalentes (não mudam comportamento observável); **31 são buracos reais nos testes**.
- **Não há bug de produção no domínio.** Todos os achados são de *teste fraco* (o código faz a coisa certa, mas nenhum teste falharia se deixasse de fazer).
- **Achado novo mais importante (não está na revisão):** o teste `não liquida transação terminal` só checa `toThrow()`. Se alguém remover a guarda de `settleWager`, a wallet é **debitada de novo em memória** (75.00 → 50.00, versão 2 → 3) e o teste continua verde.
- **O teste de "hash estável" é tautológico:** compara `computeWagerPayloadHash(payload)` com `canonicalHash(payload)`, ou seja, o código com ele mesmo. Por isso trocar SHA-256 por SHA3 passa. Correção: comparar com um digest fixo calculado fora do código (abaixo).
- **Bloqueio de processo:** o `handoff.md` congela `test/unit/**` e `src/**/domain/**`, e ainda não autoriza o G3. Aplicar os testes exige sua aprovação como arquiteto. Os 26 testes da revisão **não estão no repo** (rodaram numa cópia temporária da branch experimental `test/g1-infra`), então terão de ser reescritos.

## Como reproduzir (mutation testing manual)

A ideia do *mutation testing*: você estraga o código de propósito (uma "mutação"), roda os testes e vê se algum falha. Se **nenhum** falha, a mutação "sobreviveu" e o comportamento estragado não está protegido.

Os scripts estão em [`mut.py`](2026-11-28-mutacoes/mut.py) e [`muts.py`](2026-11-28-mutacoes/muts.py). Rode sempre numa **cópia** do repo (fish):

```fish
cp -r ~/p/backend-challenge /tmp/bc-mut-$fish_pid
cd /tmp/bc-mut-$fish_pid; and bun install
python3 ~/p/backend-challenge/docs/reviews/2026-11-28-mutacoes/muts.py; and python3 ~/p/backend-challenge/docs/reviews/2026-11-28-mutacoes/mut.py /tmp/bc-mut-$fish_pid muts.json
```

Cada linha sai como `ID  KILLED|SURVIVED  nº-de-testes-que-falharam  descrição`. O script restaura o arquivo após cada mutação.

## Foco 1 · Correções (achado por achado)

Prioridade: **Alta** = invariante financeira, de idempotência ou de estado sem proteção real. **Média** = contrato (ADR/spec) sem proteção. **Baixa** = detalhe ou defesa redundante.

### Achados da revisão

| # | Achado da revisão | Reproduzi? | Prioridade | Correção proposta |
|---|---|---|---|---|
| 1 | `Wallet.open` com saldo negativo e IDs de abertura dá erro de tipo errado | Sim (W1). O teste existente não passa `opening`, então cai em outro `InvalidWalletError` por acaso | Média (INV-F02) | Novo caso em `wallet.test.ts`: negativo **com** `opening` → `toThrow(InvalidWalletError)` |
| 2 | Política ignora `walletId` divergente | Sim (P1). Só existe teste para `playerId` | Alta (INV-F10, README §7) | Caso `walletId` diferente → `REJECT PLAYER_WALLET_MISMATCH` |
| 3 | Contexto da referência: player, carteira e moeda | Sim (P3, P4, P5). provider e round já estão cobertos | Alta (INV-F10) | `test.each` com os 5 campos do contexto → `REFERENCE_MISMATCH` |
| 4 | WIN/LOSS aceitando referência a WIN; ROLLBACK a ROLLBACK | Sim (T1, T2, T3). Só REFUND→WIN é testado | Alta (README §7 regra 3) | Matriz completa `ALLOWED_REFERENCE_KINDS`: para cada kind × kind referenciado, espera OK ou `REFERENCE_KIND_NOT_ALLOWED` |
| 5 | Referência em `PENDING` rejeitada em vez de aguardar | Sim (P8). Só `PENDING_REFERENCE` é testado | Alta (ADR-009) | Referência com status `PENDING` (via `rehydrate`) → `WAIT_REFERENCE` |
| 6 | SHA3 no lugar de SHA-256 passa | Sim (H1). Causa: o teste de regressão é tautológico | Alta (ADR-004: o algoritmo é contrato) | Golden digest fixo, ver abaixo |
| 7 | Fixar o provider no hash passa | Sim, **só se fixar no valor do fixture** (`'provider-a'`, H6). Fixar em outro valor é pego. Idem `externalTransactionId` (H7, novo) | Alta (ADR-004) | Adicionar `providerId`, `externalTransactionId`, `playerId`, `gameId` ao `test.each` "muda quando X muda" |
| 8 | Referência só com espaços aceita | Sim (T5). **Novo:** o mesmo vale para todos os campos obrigatórios (T6, `trim()` sem teste) | Média | Casos `'   '` em `campos obrigatórios` e na referência |
| 9 | `FAILED` perde o código | Sim (T8) | Média (INV-S02) | `fail(code)` → `failureCode === code` |
| 10 | `REJECTED` perde o saldo observado | Sim (T9). **Novo:** o mesmo no caminho do worker esgotado (S2, `settleWager` → `REFERENCE_NOT_FOUND`) | Alta (INV-I03, ADR-004 item 4) | Checar `resultBalance` após `reject` e após esgotar retries no worker |
| 11 | Constantes do retry (1 s, 5 min, 12, 1 h) e teto < base | Sim (R1–R5). Os off-by-one de `isExhausted` estão cobertos | Média (ADR-009) | Testar `DEFAULT` pelos valores observáveis (sequência 1 s, 2 s, 4 s… teto 300 s; esgota em 12; esgota em 1 h) e `of({base: 10, max: 5})` → `RangeError` |
| 12 | Eventos com `failureCode` e `nextAttemptAt` errados | Sim (E1, E2) | Média (INV-M05, `spec/04`) | Checar `data.failureCode` e `data.nextAttemptAt === tx.nextAttemptAt.toISOString()` |
| 13 | Inbox aceita consumer vazio | Sim (I1) | Baixa | Caso `consumerName: ''` |
| 14 | Inbox e outbox perdem estado terminal ao reidratar | Sim (I2, O1) | Média (INV-I05, INV-M02: G4 depende disso) | `rehydrate` com `processedAt`/`publishedAt` → `isProcessed()` / `!isPending()` |
| 15 | Remover checagem de moeda de `balanceAfter` passa | Sim (L2). **Mutante equivalente**: `isBalanced()` lança o mesmo erro | — | **Não corrigir o código.** Manter a checagem (mensagem mais clara) e registrar como equivalente |
| 16 | Remover checagem de moeda de `Wallet.credit` passa | Sim (W4). Equivalente: `Money.add` lança o mesmo `CurrencyMismatchError`. **Novo:** `debit` idem (W5) | — | **Não corrigir.** Defesa em profundidade; registrar como equivalente |
| 17 | `/health/live` 404 com unitários verdes | Não verifiquei (é G1, fora do domínio; a outra thread cobre) | — | — |

### Achados novos (não estão na revisão)

| # | Achado | Prova | Prioridade | Correção proposta |
|---|---|---|---|---|
| N1 | **Liquidar transação terminal muta a wallet** se a guarda de `settleWager` sair. O teste só checa `toThrow()` e não vê que o débito aconteceu antes de `markProcessed` lançar | S3: sem a guarda, saldo 75.00 → 50.00 e versão 2 → 3, teste verde | **Alta** (INV-S01, INV-F03) | No teste: guardar `balance`/`version` antes e checar que não mudaram. Opcional, no código (exige aprovação, `domain/` congelado): trocar `throw new Error` por `InvalidTransactionStateError` para o ADR-010 classificar |
| N2 | Ledger com `balanceBefore` em outra moeda: sem a checagem, sai `CurrencyMismatchError` em vez de `InvalidLedgerEntryError`. O `test.each` do ledger usa `toThrow()` genérico e só testa `balanceAfter` | L1 sobrevive | Média (INV-F04) | Trocar `toThrow()` por `toThrow(InvalidLedgerEntryError)` em todo o `test.each` e adicionar o caso `balanceBefore` USD |
| N3 | `walletVersion` fracionário aceito | L4 sobrevive | Baixa (o DB `integer` também barra) | Caso `walletVersion: 1.5` |
| N4 | `updatedAt` não atualizado após débito/crédito | W7 sobrevive | Baixa | Checar `w.updatedAt` igual a `ctx.at` após `debit`/`credit` |
| N5 | `Money.fromStored` sem teste de limite | M2 (19 dígitos) sobrevive | Média (ADR-003, `numeric(20,2)`) | `fromStored('999999999999999999.99')` ok; com 19 dígitos → `InvalidMoneyError`; sinal negativo ok |
| N6 | Truncamento de `lastError` (1000 caracteres) sem teste | O2 sobrevive | Baixa | `scheduleRetry(now, 'x'.repeat(2000))` → `length === 1000` |

### Golden digest do hash (correção do achado 6)

Calculado fora do código (Python `hashlib`, `json.dumps(sort_keys=True, separators=(',',':'))`) para o `payload` do `canonical-hash.test.ts`:

```ts
test('valor fixo: sha256 do JSON canônico (contrato da ADR-004)', () => {
  expect(canonicalJson(payload)).toBe(
    '{"externalTransactionId":"transaction-123","gameId":"fortune-chimp","kind":"BET","money":{"amount":"25.00","currency":"BRL"},"playerId":"0192f28f-5dc0-7d58-bdb2-814ad6a0f4a1","providerId":"provider-a","roundId":"round-987","walletId":"0192f291-27dd-7d3f-8071-5f8685deef37"}',
  );
  expect(computeWagerPayloadHash(payload)).toBe('629836932b79106b99523d06a1e7fa80689b0ea1e1c47aa3f0a5a2c87d0c4344');
});
```

Lição didática: um teste de regressão só protege se o **oráculo** (o valor esperado) vier de fora do código testado. `expect(f(x)).toBe(g(x))`, quando `f` chama `g`, é sempre verde.

## Foco 2 · Novos testes

### 2a. Unitários que podem entrar já (após sua aprovação para tocar `test/unit/`)

| Arquivo | Nome do teste | O que prova | Cobre | Mata |
|---|---|---|---|---|
| `wager-rules.test.ts` | `não liquida transação terminal e não altera a wallet` | Erro + saldo, versão e eventos intactos | INV-S01, INV-F03 | S3 |
| `wager-rules.test.ts` | `walletId divergente → PLAYER_WALLET_MISMATCH` | A wallet carregada é a da aposta | INV-F10 | P1 |
| `wager-rules.test.ts` | `referência de outro %s → REFERENCE_MISMATCH` (each: provider, player, wallet, moeda, round) | Contexto completo da referência | INV-F10 | P3–P5 |
| `wager-rules.test.ts` | `%s referenciando %s → %s` (matriz de kinds) | `ALLOWED_REFERENCE_KINDS` inteira | README §7.3 | T1–T3 |
| `wager-rules.test.ts` | `referência em PENDING aguarda` | Não rejeita referência em voo | ADR-009 | P8 |
| `wager-rules.test.ts` | `worker esgotado rejeita com saldo observado` | `REFERENCE_NOT_FOUND` + `resultBalance` | INV-S05, INV-I03 | S2 |
| `wager-transaction.test.ts` | `reject guarda código e saldo`, `fail guarda código` | Campos para replay | INV-S02, INV-I03 | T8, T9 |
| `wager-transaction.test.ts` | `campos só com espaços são inválidos` (each: obrigatórios + referência) | `trim()` | spec/01 | T5, T6 |
| `wager-transaction.test.ts` | `política padrão: 1 s, 2 s, 4 s… teto 300 s; esgota em 12 ou 1 h` e `teto < base é RangeError` | Constantes da ADR-009 | ADR-009, INV-S05 | R1–R5 |
| `wallet.test.ts` | `saldo negativo com abertura é InvalidWalletError` | Tipo do erro | INV-F02 | W1 |
| `wallet.test.ts` | `ledger: rejeita %s com InvalidLedgerEntryError` (+ `balanceBefore` USD, versão 1.5) | Tipo do erro e versão inteira | INV-F04 | L1, L4 |
| `wallet.test.ts` | `movimento atualiza updatedAt` | Carimbo de tempo | — | W7 |
| `money.test.ts` | `fromStored: limite de numeric(20,2)` | 18 dígitos ok, 19 não | ADR-003, INV-F01 | M2 |
| `canonical-hash.test.ts` | golden digest (acima) + `muda quando providerId/externalTransactionId/playerId/gameId muda` | Algoritmo e campos do hash | ADR-004, INV-I02 | H1, H6, H7 |
| `messaging.test.ts` | `Rejected carrega failureCode`, `PendingReference carrega nextAttemptAt` | Payload do evento | INV-M05, spec/04 | E1, E2 |
| `messaging.test.ts` | `rehydrate preserva processedAt/publishedAt`, `consumer vazio é inválido`, `lastError truncado em 1000` | Estado terminal após reidratar | INV-I05, INV-M02 | I1, I2, O1, O2 |

São cerca de 26 testes (casos de `test.each` contados um a um), o mesmo tamanho da revisão. Depois de aplicados, rodar `bun run test:unit` e a matriz de mutações: o esperado são só os 3 equivalentes sobrevivendo.

### 2b. Unitários que só existem no G3 (o código ainda não existe)

| Teste | Por quê | Cobre |
|---|---|---|
| Os **5 casos** de `idempotencyKey` × `externalTransactionId` | `INV-I02` pede "unit dos 5 casos", mas não há função pura para isso no domínio hoje. No G3, se a regra for extraída numa função pura (`classify…`), ela ganha teste unitário; a garantia real continua no banco | ADR-004, INV-I02 |
| Classificação de erros do PostgreSQL (SQLSTATE → transitório ou violação) | Função pura do G3 | ADR-010 |
| Mappers `rehydrate` com `Money` em `9999999999999999.99` e `result_balance_currency` | Mappers são do G3 | ADR-003, INV-I03 |

### 2c. Só provados com banco/fila reais (G3/G4)

Nada disso pode virar unitário, porque a garantia mora no PostgreSQL ou no SQS e mock é proibido fora de `test/unit/` (AGENTS.md). Concordo com a tabela da revisão; o essencial:

- **G3:** C1 (50× a mesma BET → 1 lançamento, 49 replays), C2 (duas apostas de 80.00 em 100.00 → saldo 20.00), C3 (sem lock global), 409 por hash divergente, replay do saldo e moeda persistidos, rollback com falha injetada antes do commit (INV-M03), migration 0002. Tudo terminando em `assertLedgerConsistent`.
- **G4:** inbox com redelivery (INV-I05), ack só após commit e C5 (INV-M04), outbox com `SKIP LOCKED` e C6 (INV-M01), worker de `PENDING_REFERENCE` e C7, REFUND ∥ ROLLBACK da mesma BET (INV-F09, ADR-007), DLQ.

## Recomendação de ordem

1. Você aprova tocar `test/unit/` (e, se quiser, a troca do `throw new Error` em `settleWager`). Sem isso, nada aqui pode ser aplicado.
2. Primeiro commit do G3, antes da migration 0002: `test(g2): fortalece testes unitários (mutation testing)`, com os testes da seção 2a e esta análise em `docs/reviews/`.
3. Evidência do passo: `bun run test:unit` verde + matriz de mutações com só os 3 equivalentes sobrevivendo.

## Resultado da aplicação (2026-11-28, aprovado pelo arquiteto)

Os testes da seção 2a foram aplicados em `test/unit/` (só testes; `src/` intocado, o `throw new Error` de `settleWager` ficou como está).

- `bun run test:unit` → **210 pass, 0 fail** (antes 153), 385 `expect()`.
- `tsc --noEmit` estrito com `src/`, `test/unit/` e `test/support/` → sem erros.
- `bun run check:domain-purity` → OK (17 arquivos).
- Matriz de mutações (`muts.py`, 69 mutações) → **66 mortas**; sobrevivem só os 3 equivalentes (W4, W5, L2).

Mudanças em testes existentes, todas para tornar o teste mais forte: o `test.each` de contexto da referência agora varia a **referência** (antes variava a transação e caía em `PLAYER_WALLET_MISMATCH` por acaso) e exige `REFERENCE_MISMATCH`; o `test.each` do ledger exige `InvalidLedgerEntryError`; `não liquida transação terminal` passou a checar a wallet intacta.
