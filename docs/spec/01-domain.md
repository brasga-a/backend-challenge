# Spec 01 — Domínio

> Código em `src/shared/` e `src/modules/*/domain/`. **Zero** imports de NestJS, MikroORM, `pg`, `aws-sdk`.
> Regra de modelagem: construtor `private` + factories estáticas (`create`/`open`/`from`, `rehydrate`). `rehydrate` não revalida transições.

## Money (`src/shared/money.ts`)

- Estado: `private readonly minor: bigint`, `readonly currency: string`.
- `Money.from({amount, currency})`:
  - `amount` deve casar `^(0|[1-9]\d{0,15})\.\d{2}$` → senão `InvalidMoneyError`;
  - `currency` deve casar `^[A-Z]{3}$` → senão `InvalidMoneyError`;
  - `minor = BigInt(inteiro) * 100n + BigInt(centavos)`.
- `Money.zero(currency)`.
- `Money.fromStored(amount, currency)`: reidratação da persistência (`numeric` chega como string); mesma escala 2, aceita sinal e até 18 dígitos inteiros. Usado pelos mappers (ADR-002) e pela reconciliação.
- `add`, `subtract`, `negate` → nova instância; `assertSameCurrency` lança `CurrencyMismatchError`.
  - `subtract` **pode** produzir negativo (é aritmética); quem proíbe saldo negativo é a `Wallet`.
  - `Money.from` rejeita negativo (contrato de entrada).
- `isZero/isPositive/isNegative/isLessThan/equals`.
- `toString()` → `"25.00"` (sempre 2 casas; negativo `"-25.00"`). `toJSON()` → `MoneyProps`.

Testes: escala (`"25"`, `"25.5"`, `"25.555"` rejeitados), `"1e3"`, `"NaN"`, `"Infinity"`, `""`, `" 1.00"`, `"-1.00"`, `"01.00"`, moeda `"brl"`, soma/subtração exatas (`0.10 + 0.20 == 0.30`), imutabilidade, conflito de moeda, valores grandes (16 dígitos).

## Erros de domínio (`src/shared/errors.ts`)

```ts
abstract class DomainError extends Error { abstract readonly code: string }
InvalidMoneyError, CurrencyMismatchError, InsufficientFundsError,
InvalidTransactionStateError, InvalidLedgerEntryError, ...
```

`BusinessRejection` (não é exceção — é resultado): `{ code: FailureCode }`. Regras de negócio retornam rejeição; exceções ficam para erro de programação e de validação.

## FailureCode (`src/modules/wagering/domain/failure-code.ts`)

Enum string com a taxonomia de ARCHITECTURE §8.1.

## Wallet (Aggregate Root)

```ts
static open({id, playerId, initialBalance, now}): { wallet: Wallet; opening?: ... }
static rehydrate(state: WalletState): Wallet
debit(money: Money, tx: {transactionId, now}): Result<WalletLedgerEntry, 'INSUFFICIENT_FUNDS'>
credit(money: Money, tx: {transactionId, now}): WalletLedgerEntry
```

- `open`: `version = 1`. Se `initialBalance > 0`, o saldo é aplicado e o lançamento OPENING é gerado com `wallet_version = 1` (a criação já é a versão 1 — **não** incrementa para 2).
- `debit`/`credit`: verificam moeda; calculam `before`/`after`; `version++`; `updatedAt = now`; retornam o `WalletLedgerEntry` criado — saldo e ledger nascem juntos, impossível alterar um sem o outro.
- `debit` com `after < 0` → rejeição `INSUFFICIENT_FUNDS`, **sem** alterar estado. A variação para reversão (`REVERSAL_INSUFFICIENT_FUNDS`) é decidida pelo serviço de domínio que chama `debit`.
- Sem setter de saldo.

Testes: open com 0 (sem lançamento, versão 1), open com saldo (1 lançamento CREDIT, versão 1), débito exato até zero, débito acima → rejeição e estado intacto, versão só muda quando saldo muda, conflito de moeda.

## WalletLedgerEntry

Todos os campos `readonly`, sem métodos de mutação. `create()` lança `InvalidLedgerEntryError` se `!isBalanced()` ou `money <= 0` ou moedas diferentes.

## WagerTransaction

Conforme README §6.3, mais:
- `resultBalance?: Money` (saldo observado na decisão, para replay);
- `attempts`, `nextAttemptAt` (para `PENDING_REFERENCE`);
- `scheduleReferenceRetry(now)`: `attempts++`, `nextAttemptAt = now + min(2^attempts, 300) s`;
- `referenceRetryExhausted(now, createdAt)`: `attempts >= 12 || now - createdAt >= 1h`.

Transições válidas:

| De | Para | Método |
|---|---|---|
| PENDING | PROCESSED | `markProcessed(refId, at, resultBalance)` |
| PENDING | REJECTED | `reject(code, resultBalance)` |
| PENDING | PENDING_REFERENCE | `markPendingReference(now)` |
| PENDING | FAILED | `fail(code)` |
| PENDING_REFERENCE | PROCESSED / REJECTED / FAILED | idem |
| PENDING_REFERENCE | PENDING_REFERENCE | `scheduleReferenceRetry(now)` |
| terminal | qualquer | **`InvalidTransactionStateError`** |

`create()`: rejeita `kind = OPENING` vindo de fora (factory separada `createOpening()`), exige referência para REFUND/ROLLBACK.

`ledgerDirectionFor(reference?)`:
BET→DEBIT, WIN→CREDIT, REFUND→CREDIT, ROLLBACK→inverso da direção da referência (BET→CREDIT; WIN/REFUND→DEBIT), LOSS→lança (não afeta saldo).

## Serviço de domínio: `WagerPolicy` (puro)

`decide(tx, wallet, reference | null | 'PENDING'): Decision` — concentra a tabela de regras (README §7) num lugar testável sem banco:

```ts
type Decision =
  | { type: 'APPLY'; direction: LedgerDirection; referenceId?: string }
  | { type: 'NO_BALANCE_EFFECT'; referenceId?: string }      // LOSS
  | { type: 'REJECT'; code: FailureCode }
  | { type: 'WAIT_REFERENCE' }
```

Ordem de verificação: player/wallet → moeda → referência (existência → mesma wallet/player/round/moeda → kind permitido → status PROCESSED → valor igual → já revertida) → saldo.

`alreadyReversed` é informado pelo repositório (consulta sob o lock da wallet); o índice único parcial é a rede de segurança.

## Eventos de integração

`IntegrationEvent<T>` abstrata (README §11) + `WagerTransactionProcessed`, `WagerTransactionRejected`, `WalletBalanceChanged`, `WagerTransactionPendingReference`. `eventType` e `version` como `readonly` no tipo; `data` só com `MoneyProps`. `OutboxMessage.enqueue(event)`.
