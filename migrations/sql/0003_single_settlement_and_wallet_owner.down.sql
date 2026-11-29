DROP TRIGGER trg_wallet_owner_immutable ON wallets;
DROP FUNCTION forbid_owner_change();
ALTER TABLE wallets
  DROP CONSTRAINT ck_wallet_owner,
  DROP COLUMN owner_provider_id;
ALTER TABLE wager_transactions DROP CONSTRAINT ck_tx_settlement_resolved;
DROP INDEX uq_tx_single_settlement;
