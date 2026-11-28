-- Migration 0003 (G8; spec/02-database.md § Migration 0003).
-- uq_tx_single_settlement: no máximo um WIN/LOSS PROCESSED por BET (ADR-014), como uq_tx_single_reversal (ADR-007).
-- ck_tx_settlement_resolved: WIN/LOSS com referência só fica PROCESSED com a referência resolvida, senão o índice
-- acima não compara (NULL não colide), como ck_tx_reversal_resolved na 0002.
-- wallets.owner_provider_id: dono da wallet = primeiro provider que operou (ADR-006 § Dono da wallet); imutável
-- depois de definido (trigger). Backfill: o provider da 1ª operação não interna de cada wallet.
-- Pré-condição em base com dados: nenhuma BET com dois WIN/LOSS PROCESSED (senão o CREATE UNIQUE INDEX falha e a
-- migration inteira volta; corrigir os dados antes, não o índice).
CREATE UNIQUE INDEX uq_tx_single_settlement ON wager_transactions (reference_transaction_id)
  WHERE status = 'PROCESSED' AND kind IN ('WIN','LOSS');

ALTER TABLE wager_transactions
  ADD CONSTRAINT ck_tx_settlement_resolved CHECK (
    status <> 'PROCESSED' OR kind NOT IN ('WIN','LOSS')
    OR reference_external_transaction_id IS NULL OR reference_transaction_id IS NOT NULL);

ALTER TABLE wallets
  ADD COLUMN owner_provider_id text,
  ADD CONSTRAINT ck_wallet_owner CHECK (
    owner_provider_id IS NULL OR (owner_provider_id <> '' AND owner_provider_id <> 'internal'));

UPDATE wallets w SET owner_provider_id = first_op.provider_id
FROM (
  SELECT DISTINCT ON (wallet_id) wallet_id, provider_id
  FROM wager_transactions
  WHERE provider_id <> 'internal'
  ORDER BY wallet_id, created_at, id
) first_op
WHERE first_op.wallet_id = w.id;

CREATE FUNCTION forbid_owner_change() RETURNS trigger AS $$
BEGIN
  IF OLD.owner_provider_id IS NOT NULL AND NEW.owner_provider_id IS DISTINCT FROM OLD.owner_provider_id THEN
    RAISE EXCEPTION 'wallet % already owned by %', OLD.id, OLD.owner_provider_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_wallet_owner_immutable BEFORE UPDATE OF owner_provider_id ON wallets
  FOR EACH ROW EXECUTE FUNCTION forbid_owner_change();
