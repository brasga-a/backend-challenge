# Spec 02 — Schema do banco

> **Fonte executável:** [`migrations/sql/0001_initial.up.sql`](../../migrations/sql/0001_initial.up.sql) / `.down.sql`, validados em PostgreSQL 16 por [`test/schema/schema-check.sql`](../../test/schema/schema-check.sql) (`bun run test:schema`). Se este texto divergir do SQL, o SQL vence. Diferenças do SQL em relação ao texto abaixo: FK composta `(wallet_id, currency) → wallets(id, currency)` no ledger (com `uq_wallet_id_currency`), `ck_tx_no_self_reference`, `ix_tx_wallet`, triggers de DELETE/TRUNCATE também em `wager_transactions`. Os nomes de constraint abaixo são os do SQL.

> Restrição 9 do README: unicidade, imutabilidade e não-negatividade **no schema**. Este arquivo é a referência para as migrations.
> Migrations MikroORM, versionadas, cada uma com `up()` **e** `down()`.

## Tipos

```sql
CREATE TYPE wager_kind   AS ENUM ('OPENING','BET','WIN','LOSS','REFUND','ROLLBACK');
CREATE TYPE wager_status AS ENUM ('PENDING_REFERENCE','PROCESSED','REJECTED','FAILED');
CREATE TYPE ledger_direction AS ENUM ('DEBIT','CREDIT');
```

`PENDING` não existe no banco (só em memória — ver ARCHITECTURE §7).

## wallets

```sql
CREATE TABLE wallets (
  id              uuid PRIMARY KEY,
  player_id       uuid        NOT NULL,
  currency        char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  balance_amount  numeric(20,2) NOT NULL CHECK (balance_amount >= 0),
  version         integer     NOT NULL CHECK (version >= 1),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_wallet_player_currency UNIQUE (player_id, currency)
);
```

## wager_transactions

```sql
CREATE TABLE wager_transactions (
  id                                uuid PRIMARY KEY,
  provider_id                       text NOT NULL,
  external_transaction_id           text NOT NULL,
  idempotency_key                   text NOT NULL,
  payload_hash                      char(64) NOT NULL,
  wallet_id                         uuid NOT NULL REFERENCES wallets(id),
  player_id                         uuid NOT NULL,
  round_id                          text NOT NULL,
  game_id                           text NOT NULL,
  kind                              wager_kind NOT NULL,
  amount                            numeric(20,2) NOT NULL CHECK (amount >= 0),
  currency                          char(3) NOT NULL,
  reference_external_transaction_id text,
  reference_transaction_id          uuid REFERENCES wager_transactions(id),
  status                            wager_status NOT NULL,
  failure_code                      text,
  result_balance_amount             numeric(20,2),   -- saldo observado no momento da decisão (replay)
  attempts                          integer NOT NULL DEFAULT 0,
  next_attempt_at                   timestamptz,
  created_at                        timestamptz NOT NULL DEFAULT now(),
  processed_at                      timestamptz,

  CONSTRAINT uq_tx_provider_key      UNIQUE (provider_id, idempotency_key),
  CONSTRAINT uq_tx_provider_external UNIQUE (provider_id, external_transaction_id),

  -- REFUND/ROLLBACK exigem referência
  CONSTRAINT ck_tx_reference_required CHECK (
    kind NOT IN ('REFUND','ROLLBACK') OR reference_external_transaction_id IS NOT NULL),
  -- BET/WIN/REFUND/ROLLBACK/OPENING têm valor > 0; LOSS pode ser 0
  CONSTRAINT ck_tx_amount_positive CHECK (kind = 'LOSS' OR amount > 0),
  -- consistência de status
  CONSTRAINT ck_tx_failure_code CHECK (
    (status IN ('REJECTED','FAILED')) = (failure_code IS NOT NULL)),
  CONSTRAINT ck_tx_processed_at CHECK (
    (status = 'PROCESSED') = (processed_at IS NOT NULL)),
  CONSTRAINT ck_tx_pending_schedule CHECK (
    status <> 'PENDING_REFERENCE' OR next_attempt_at IS NOT NULL),
  -- OPENING é interno
  CONSTRAINT ck_tx_opening_internal CHECK ((kind = 'OPENING') = (provider_id = 'internal'))
);

-- uma reversão por referência (ADR-007; ARCHITECTURE §8, interpretação 1)
CREATE UNIQUE INDEX uq_tx_single_reversal ON wager_transactions (reference_transaction_id)
  WHERE status = 'PROCESSED' AND kind IN ('REFUND','ROLLBACK');

-- worker de referências pendentes
CREATE INDEX ix_tx_pending_due ON wager_transactions (next_attempt_at)
  WHERE status = 'PENDING_REFERENCE';

-- resolução de referência e de pendentes pela referência
CREATE INDEX ix_tx_ref_external ON wager_transactions (provider_id, reference_external_transaction_id)
  WHERE reference_external_transaction_id IS NOT NULL;

-- terminal é imutável (trigger)
CREATE FUNCTION forbid_terminal_change() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('PROCESSED','REJECTED','FAILED') THEN
    RAISE EXCEPTION 'wager_transaction % is terminal (%)', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_tx_terminal BEFORE UPDATE ON wager_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_terminal_change();
CREATE TRIGGER trg_tx_no_delete BEFORE DELETE ON wager_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();   -- definida abaixo
```

## wallet_ledger_entries (imutável)

```sql
CREATE TABLE wallet_ledger_entries (
  id              uuid PRIMARY KEY,
  wallet_id       uuid NOT NULL REFERENCES wallets(id),
  transaction_id  uuid NOT NULL REFERENCES wager_transactions(id),
  wallet_version  integer NOT NULL CHECK (wallet_version >= 1), -- versão da wallet APÓS o lançamento
  direction       ledger_direction NOT NULL,
  amount          numeric(20,2) NOT NULL CHECK (amount > 0),
  currency        char(3) NOT NULL,
  balance_before  numeric(20,2) NOT NULL CHECK (balance_before >= 0),
  balance_after   numeric(20,2) NOT NULL CHECK (balance_after  >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT uq_ledger_wallet_tx      UNIQUE (wallet_id, transaction_id), -- ≤1 lançamento por tx/wallet
  CONSTRAINT uq_ledger_wallet_version UNIQUE (wallet_id, wallet_version), -- detecta lost update; cursor
  CONSTRAINT ck_ledger_arithmetic CHECK (
       (direction = 'CREDIT' AND balance_after = balance_before + amount)
    OR (direction = 'DEBIT'  AND balance_after = balance_before - amount))
);

CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is forbidden (append-only)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_ledger_append_only BEFORE UPDATE OR DELETE ON wallet_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
-- TRUNCATE também
CREATE TRIGGER trg_ledger_no_truncate BEFORE TRUNCATE ON wallet_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
```

Ordem nas migrations: criar `forbid_mutation()` **antes** das tabelas que a usam.

Opcional (diferencial): `REVOKE UPDATE, DELETE, TRUNCATE ON wallet_ledger_entries FROM app_user;` com usuário de aplicação separado do dono do schema.

## inbox_messages

```sql
CREATE TABLE inbox_messages (
  consumer_name text NOT NULL,
  message_id    text NOT NULL,
  payload_hash  char(64) NOT NULL,          -- hash de envelope: idempotencyKey + campos de negócio (ADR-004)
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  PRIMARY KEY (consumer_name, message_id)
);
```

## outbox_messages

```sql
CREATE TABLE outbox_messages (
  id              uuid PRIMARY KEY,          -- = eventId
  aggregate_id    uuid NOT NULL,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,            -- envelope IntegrationEvent.toJSON()
  occurred_at     timestamptz NOT NULL,
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  last_error      text
);
CREATE INDEX ix_outbox_due ON outbox_messages (next_attempt_at, occurred_at)
  WHERE published_at IS NULL;
```

## Migration 0002 (criada no G3, com `up` e `down`)

Decidida no plano de correção (D4, D5). Arquivos `migrations/sql/0002_*.{up,down}.sql`, executados por `Migration0002` como a 0001.

```sql
ALTER TABLE wager_transactions
  ADD COLUMN result_balance_currency char(3),                      -- moeda do saldo observado (= moeda da wallet; ADR-010)
  ADD CONSTRAINT ck_tx_result_balance_pair CHECK (
    (result_balance_amount IS NULL) = (result_balance_currency IS NULL)),
  ADD CONSTRAINT ck_tx_reversal_resolved CHECK (                   -- ADR-007 R3: índice único não compara NULL
    status <> 'PROCESSED' OR kind NOT IN ('REFUND','ROLLBACK') OR reference_transaction_id IS NOT NULL);
```

`down`: remove as duas constraints e a coluna. Casos novos em `test/schema/schema-check.sql`: reversão `PROCESSED` sem `reference_transaction_id` falha; `result_balance_amount` sem moeda falha.

## Migration 0003 (G8, com `up` e `down`)

Plano do G8 (D10, D11); ADR-014 e ADR-006 § Dono da wallet. Arquivos `migrations/sql/0003_single_settlement_and_wallet_owner.{up,down}.sql`.

```sql
CREATE UNIQUE INDEX uq_tx_single_settlement ON wager_transactions (reference_transaction_id)
  WHERE status = 'PROCESSED' AND kind IN ('WIN','LOSS');                -- ADR-014: um resultado por BET
ALTER TABLE wager_transactions ADD CONSTRAINT ck_tx_settlement_resolved CHECK (
  status <> 'PROCESSED' OR kind NOT IN ('WIN','LOSS')
  OR reference_external_transaction_id IS NULL OR reference_transaction_id IS NOT NULL);
ALTER TABLE wallets
  ADD COLUMN owner_provider_id text,                                    -- dono = 1º provider que operou
  ADD CONSTRAINT ck_wallet_owner CHECK (
    owner_provider_id IS NULL OR (owner_provider_id <> '' AND owner_provider_id <> 'internal'));
-- backfill: provider da 1ª operação não interna; trigger trg_wallet_owner_immutable (dono definido não muda)
```

`down`: remove trigger, função, constraint, coluna e índice. Casos novos em `test/schema/schema-check.sql`: 2º WIN/LOSS `PROCESSED` da mesma BET falha; WIN `PROCESSED` com referência sem `reference_transaction_id` falha; dono `internal`, troca de dono e dono anulado falham.

## Migration 0004 (G8, com `up` e `down`)

ADR-012 passo 2 (ADR-005 R7). Arquivos `migrations/sql/0004_outbox_pending_index.{up,down}.sql`.

```sql
CREATE INDEX ix_outbox_pending ON outbox_messages (occurred_at) WHERE published_at IS NULL;
```

`down`: `DROP INDEX`. O claim do publisher (`where published_at is null and next_attempt_at <= now() order by occurred_at limit 10`) passa a ler as pendentes já na ordem, sem ordenar o backlog em disco. Caso novo em `test/schema/schema-check.sql`: o índice existe com o predicado parcial.

## Testes obrigatórios do schema (integração)

- `UPDATE`/`DELETE` em ledger falham;
- `balance_amount < 0` falha;
- 2ª wallet para mesmo `player_id+currency` falha;
- lançamento com aritmética errada falha;
- 2ª reversão `PROCESSED` da mesma referência falha (REFUND + ROLLBACK inclusive);
- reversão `PROCESSED` sem `reference_transaction_id` falha (0002);
- 2º resultado (WIN/LOSS) `PROCESSED` da mesma BET falha; dono da wallet não muda depois de definido (0003);
- `UPDATE` em transação terminal falha;
- índice parcial `ix_outbox_pending` existe (0004);
- `migration:down` até zero e `up` de novo funcionam.
