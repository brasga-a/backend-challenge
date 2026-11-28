-- 0001_initial — reverso
DROP TABLE IF EXISTS outbox_messages;
DROP TABLE IF EXISTS inbox_messages;
DROP TABLE IF EXISTS wallet_ledger_entries;
DROP TABLE IF EXISTS wager_transactions;
DROP TABLE IF EXISTS wallets;
DROP FUNCTION IF EXISTS forbid_terminal_change();
DROP FUNCTION IF EXISTS forbid_mutation();
DROP TYPE IF EXISTS ledger_direction;
DROP TYPE IF EXISTS wager_status;
DROP TYPE IF EXISTS wager_kind;
