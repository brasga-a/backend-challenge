-- Migration 0002 (spec/02-database.md § Migration 0002; plano de correção D4, D5).
-- result_balance_currency: o replay devolve o saldo na moeda da wallet (ADR-010, INV-I03).
-- ck_tx_reversal_resolved: o índice único uq_tx_single_reversal não compara NULL (ADR-007 R3).
ALTER TABLE wager_transactions
  ADD COLUMN result_balance_currency char(3),
  ADD CONSTRAINT ck_tx_result_balance_pair CHECK (
    (result_balance_amount IS NULL) = (result_balance_currency IS NULL)),
  ADD CONSTRAINT ck_tx_reversal_resolved CHECK (
    status <> 'PROCESSED' OR kind NOT IN ('REFUND','ROLLBACK') OR reference_transaction_id IS NOT NULL);
