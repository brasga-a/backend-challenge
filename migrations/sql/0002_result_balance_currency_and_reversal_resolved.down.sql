ALTER TABLE wager_transactions
  DROP CONSTRAINT ck_tx_reversal_resolved,
  DROP CONSTRAINT ck_tx_result_balance_pair,
  DROP COLUMN result_balance_currency;
