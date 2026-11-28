-- 0001_initial — schema financeiro (docs/spec/02-database.md)
-- Executado pela migration MikroORM `Migration0001Initial` (up). Reverso: 0001_initial.down.sql

CREATE TYPE wager_kind       AS ENUM ('OPENING','BET','WIN','LOSS','REFUND','ROLLBACK');
CREATE TYPE wager_status     AS ENUM ('PENDING_REFERENCE','PROCESSED','REJECTED','FAILED');
CREATE TYPE ledger_direction AS ENUM ('DEBIT','CREDIT');

-- Bloqueia UPDATE/DELETE/TRUNCATE (append-only)
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% on % is forbidden (append-only)', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$ LANGUAGE plpgsql;

-- Bloqueia alteração de transação em estado terminal
CREATE FUNCTION forbid_terminal_change() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('PROCESSED','REJECTED','FAILED') THEN
    RAISE EXCEPTION 'wager_transaction % is terminal (%)', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ───────────────────────── wallets
CREATE TABLE wallets (
  id              uuid PRIMARY KEY,
  player_id       uuid          NOT NULL,
  currency        char(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  balance_amount  numeric(20,2) NOT NULL CHECK (balance_amount >= 0),
  version         integer       NOT NULL CHECK (version >= 1),
  created_at      timestamptz   NOT NULL DEFAULT now(),
  updated_at      timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT uq_wallet_player_currency UNIQUE (player_id, currency),
  CONSTRAINT uq_wallet_id_currency     UNIQUE (id, currency)   -- alvo da FK composta do ledger
);

-- ───────────────────────── wager_transactions
CREATE TABLE wager_transactions (
  id                                uuid PRIMARY KEY,
  provider_id                       text          NOT NULL CHECK (length(provider_id) BETWEEN 1 AND 100),
  external_transaction_id           text          NOT NULL CHECK (length(external_transaction_id) BETWEEN 1 AND 200),
  idempotency_key                   text          NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  payload_hash                      char(64)      NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  wallet_id                         uuid          NOT NULL REFERENCES wallets(id),
  player_id                         uuid          NOT NULL,
  round_id                          text          NOT NULL,
  game_id                           text          NOT NULL,
  kind                              wager_kind    NOT NULL,
  amount                            numeric(20,2) NOT NULL CHECK (amount >= 0),
  currency                          char(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reference_external_transaction_id text,
  reference_transaction_id          uuid REFERENCES wager_transactions(id),
  status                            wager_status  NOT NULL,
  failure_code                      text,
  result_balance_amount             numeric(20,2),
  attempts                          integer       NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at                   timestamptz,
  created_at                        timestamptz   NOT NULL DEFAULT now(),
  processed_at                      timestamptz,

  CONSTRAINT uq_tx_provider_key      UNIQUE (provider_id, idempotency_key),
  CONSTRAINT uq_tx_provider_external UNIQUE (provider_id, external_transaction_id),
  CONSTRAINT ck_tx_reference_required CHECK (
    kind NOT IN ('REFUND','ROLLBACK') OR reference_external_transaction_id IS NOT NULL),
  CONSTRAINT ck_tx_amount_positive CHECK (kind = 'LOSS' OR amount > 0),
  CONSTRAINT ck_tx_failure_code CHECK ((status IN ('REJECTED','FAILED')) = (failure_code IS NOT NULL)),
  CONSTRAINT ck_tx_processed_at CHECK ((status = 'PROCESSED') = (processed_at IS NOT NULL)),
  CONSTRAINT ck_tx_pending_schedule CHECK (status <> 'PENDING_REFERENCE' OR next_attempt_at IS NOT NULL),
  CONSTRAINT ck_tx_opening_internal CHECK ((kind = 'OPENING') = (provider_id = 'internal')),
  CONSTRAINT ck_tx_no_self_reference CHECK (reference_transaction_id IS DISTINCT FROM id)
);

CREATE UNIQUE INDEX uq_tx_single_reversal ON wager_transactions (reference_transaction_id)
  WHERE status = 'PROCESSED' AND kind IN ('REFUND','ROLLBACK');

CREATE INDEX ix_tx_pending_due ON wager_transactions (next_attempt_at)
  WHERE status = 'PENDING_REFERENCE';

CREATE INDEX ix_tx_ref_external ON wager_transactions (provider_id, reference_external_transaction_id)
  WHERE reference_external_transaction_id IS NOT NULL;

CREATE INDEX ix_tx_wallet ON wager_transactions (wallet_id, created_at);

CREATE TRIGGER trg_tx_terminal BEFORE UPDATE ON wager_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_terminal_change();
CREATE TRIGGER trg_tx_no_delete BEFORE DELETE ON wager_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER trg_tx_no_truncate BEFORE TRUNCATE ON wager_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ───────────────────────── wallet_ledger_entries (append-only)
CREATE TABLE wallet_ledger_entries (
  id              uuid PRIMARY KEY,
  wallet_id       uuid             NOT NULL,
  transaction_id  uuid             NOT NULL REFERENCES wager_transactions(id),
  wallet_version  integer          NOT NULL CHECK (wallet_version >= 1),
  direction       ledger_direction NOT NULL,
  amount          numeric(20,2)    NOT NULL CHECK (amount > 0),
  currency        char(3)          NOT NULL,
  balance_before  numeric(20,2)    NOT NULL CHECK (balance_before >= 0),
  balance_after   numeric(20,2)    NOT NULL CHECK (balance_after  >= 0),
  created_at      timestamptz      NOT NULL DEFAULT now(),

  -- lançamento sempre na moeda da wallet
  CONSTRAINT fk_ledger_wallet_currency FOREIGN KEY (wallet_id, currency) REFERENCES wallets (id, currency),
  CONSTRAINT uq_ledger_wallet_tx      UNIQUE (wallet_id, transaction_id),
  CONSTRAINT uq_ledger_wallet_version UNIQUE (wallet_id, wallet_version),
  CONSTRAINT ck_ledger_arithmetic CHECK (
       (direction = 'CREDIT' AND balance_after = balance_before + amount)
    OR (direction = 'DEBIT'  AND balance_after = balance_before - amount))
);

CREATE TRIGGER trg_ledger_append_only BEFORE UPDATE OR DELETE ON wallet_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER trg_ledger_no_truncate BEFORE TRUNCATE ON wallet_ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- ───────────────────────── inbox / outbox
CREATE TABLE inbox_messages (
  consumer_name text        NOT NULL,
  message_id    text        NOT NULL,
  payload_hash  char(64)    NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  PRIMARY KEY (consumer_name, message_id)
);

CREATE TABLE outbox_messages (
  id              uuid PRIMARY KEY,
  aggregate_id    uuid        NOT NULL,
  event_type      text        NOT NULL,
  payload         jsonb       NOT NULL,
  occurred_at     timestamptz NOT NULL,
  attempts        integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  last_error      text
);

CREATE INDEX ix_outbox_due ON outbox_messages (next_attempt_at, occurred_at)
  WHERE published_at IS NULL;
