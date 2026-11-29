-- Verificação rápida das constraints do schema (psql -v ON_ERROR_STOP=1 -f schema-check.sql)
-- Cada bloco espera uma falha específica; se a operação passar, o script aborta.
\set ON_ERROR_STOP 1

CREATE OR REPLACE FUNCTION pg_temp.expect_fail(sql text, expected_state text) RETURNS void AS $$
BEGIN
  BEGIN
    EXECUTE sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> expected_state THEN
      RAISE EXCEPTION 'expected % but got % (%) for: %', expected_state, SQLSTATE, SQLERRM, sql;
    END IF;
    RAISE NOTICE 'ok  [%] %', SQLSTATE, left(sql, 90);
    RETURN;
  END;
  RAISE EXCEPTION 'expected failure % but succeeded: %', expected_state, sql;
END $$ LANGUAGE plpgsql;

BEGIN;

INSERT INTO wallets VALUES ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','BRL',100.00,1,now(),now());

-- saldo negativo
SELECT pg_temp.expect_fail($$UPDATE wallets SET balance_amount = -0.01 WHERE id='00000000-0000-0000-0000-00000000000a'$$, '23514');
-- wallet duplicada player+currency
SELECT pg_temp.expect_fail($$INSERT INTO wallets VALUES ('00000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-0000000000a1','BRL',0,1,now(),now())$$, '23505');
-- moeda inválida
SELECT pg_temp.expect_fail($$INSERT INTO wallets VALUES ('00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-0000000000c1','brl',0,1,now(),now())$$, '23514');

-- transação BET processada
INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,result_balance_amount,result_balance_currency,processed_at)
VALUES ('00000000-0000-0000-0000-0000000000f1','provider-a','tx-1','provider-a:tx-1',repeat('a',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',25.00,'BRL','PROCESSED',75.00,'BRL',now());

-- idempotency key duplicada
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-2','provider-a:tx-1',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',1.00,'BRL','PROCESSED',now())$$, '23505');
-- external id duplicado com outra key
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-1','other-key',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',1.00,'BRL','PROCESSED',now())$$, '23505');
-- REFUND sem referência
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-3','k3',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','REFUND',25.00,'BRL','PROCESSED',now())$$, '23514');
-- REJECTED sem failure_code
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status)
  VALUES (gen_random_uuid(),'provider-a','tx-4','k4',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',25.00,'BRL','REJECTED')$$, '23514');
-- OPENING vindo de provider externo
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-5','k5',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','OPENING',25.00,'BRL','PROCESSED',now())$$, '23514');
-- BET com valor zero
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-6','k6',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',0,'BRL','PROCESSED',now())$$, '23514');

-- transação terminal não muda
SELECT pg_temp.expect_fail($$UPDATE wager_transactions SET round_id='x' WHERE id='00000000-0000-0000-0000-0000000000f1'$$, '23514');
-- transação não pode ser apagada
SELECT pg_temp.expect_fail($$DELETE FROM wager_transactions WHERE id='00000000-0000-0000-0000-0000000000f1'$$, '42501');

-- ledger válido
INSERT INTO wallet_ledger_entries VALUES ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f1',2,'DEBIT',25.00,'BRL',100.00,75.00,now());

-- aritmética errada
SELECT pg_temp.expect_fail($$INSERT INTO wallet_ledger_entries VALUES (gen_random_uuid(),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f1',3,'DEBIT',25.00,'BRL',100.00,80.00,now())$$, '23514');
-- 2º lançamento para a mesma transação
SELECT pg_temp.expect_fail($$INSERT INTO wallet_ledger_entries VALUES (gen_random_uuid(),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f1',3,'DEBIT',25.00,'BRL',75.00,50.00,now())$$, '23505');
-- versão de wallet repetida (lost update)
INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,result_balance_amount,result_balance_currency,processed_at)
VALUES ('00000000-0000-0000-0000-0000000000f2','provider-a','tx-7','k7',repeat('c',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',10.00,'BRL','PROCESSED',65.00,'BRL',now());
SELECT pg_temp.expect_fail($$INSERT INTO wallet_ledger_entries VALUES (gen_random_uuid(),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f2',2,'DEBIT',10.00,'BRL',75.00,65.00,now())$$, '23505');
-- moeda do lançamento diferente da wallet
SELECT pg_temp.expect_fail($$INSERT INTO wallet_ledger_entries VALUES (gen_random_uuid(),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000f2',3,'DEBIT',10.00,'USD',75.00,65.00,now())$$, '23503');
-- ledger append-only
SELECT pg_temp.expect_fail($$UPDATE wallet_ledger_entries SET amount = 1 WHERE id='00000000-0000-0000-0000-0000000000e1'$$, '42501');
SELECT pg_temp.expect_fail($$DELETE FROM wallet_ledger_entries$$, '42501');
SELECT pg_temp.expect_fail($$TRUNCATE wallet_ledger_entries CASCADE$$, '42501');

-- reversão única por referência
INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,reference_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
VALUES (gen_random_uuid(),'provider-a','tx-8','k8',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','REFUND',25.00,'BRL','tx-1','00000000-0000-0000-0000-0000000000f1','PROCESSED',90.00,'BRL',now());
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,reference_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-9','k9',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','ROLLBACK',25.00,'BRL','tx-1','00000000-0000-0000-0000-0000000000f1','PROCESSED',115.00,'BRL',now())$$, '23505');

-- PENDING_REFERENCE pode evoluir e depois congelar
INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,status,next_attempt_at)
VALUES ('00000000-0000-0000-0000-0000000000f3','provider-a','tx-10','k10',repeat('e',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','ROLLBACK',5.00,'BRL','missing','PENDING_REFERENCE',now());
SELECT pg_temp.expect_fail($$UPDATE wager_transactions SET next_attempt_at = NULL WHERE id='00000000-0000-0000-0000-0000000000f3'$$, '23514');
UPDATE wager_transactions SET attempts = 1, next_attempt_at = now() + interval '2 s' WHERE id='00000000-0000-0000-0000-0000000000f3';
UPDATE wager_transactions SET status='REJECTED', failure_code='REFERENCE_NOT_FOUND' WHERE id='00000000-0000-0000-0000-0000000000f3';
SELECT pg_temp.expect_fail($$UPDATE wager_transactions SET attempts = 2 WHERE id='00000000-0000-0000-0000-0000000000f3'$$, '23514');

-- 0002: reversão PROCESSED sem reference_transaction_id (o índice único não compara NULL; ADR-007 R3)
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-11','k11',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','REFUND',25.00,'BRL','tx-1','PROCESSED',90.00,'BRL',now())$$, '23514');
-- 0002: saldo observado sem moeda
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,status,result_balance_amount,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-12','k12',repeat('b',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','BET',1.00,'BRL','PROCESSED',99.00,now())$$, '23514');

-- 0003: um resultado (WIN/LOSS) PROCESSED por BET (ADR-014)
INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,reference_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
VALUES (gen_random_uuid(),'provider-a','tx-13','k13',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','WIN',50.00,'BRL','tx-1','00000000-0000-0000-0000-0000000000f1','PROCESSED',140.00,'BRL',now());
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,reference_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-14','k14',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','LOSS',0.00,'BRL','tx-1','00000000-0000-0000-0000-0000000000f1','PROCESSED',140.00,'BRL',now())$$, '23505');
-- 0003: WIN com referência PROCESSED sem reference_transaction_id (o índice não compararia NULL)
SELECT pg_temp.expect_fail($$INSERT INTO wager_transactions (id,provider_id,external_transaction_id,idempotency_key,payload_hash,wallet_id,player_id,round_id,game_id,kind,amount,currency,reference_external_transaction_id,status,result_balance_amount,result_balance_currency,processed_at)
  VALUES (gen_random_uuid(),'provider-a','tx-15','k15',repeat('d',64),'00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','r1','g1','WIN',5.00,'BRL','tx-1','PROCESSED',145.00,'BRL',now())$$, '23514');
-- 0003: dono da wallet não pode ser "internal" e, uma vez definido, não muda (ADR-006)
SELECT pg_temp.expect_fail($$UPDATE wallets SET owner_provider_id = 'internal' WHERE id='00000000-0000-0000-0000-00000000000a'$$, '23514');
UPDATE wallets SET owner_provider_id = 'provider-a' WHERE id='00000000-0000-0000-0000-00000000000a';
SELECT pg_temp.expect_fail($$UPDATE wallets SET owner_provider_id = 'provider-b' WHERE id='00000000-0000-0000-0000-00000000000a'$$, '23514');
SELECT pg_temp.expect_fail($$UPDATE wallets SET owner_provider_id = NULL WHERE id='00000000-0000-0000-0000-00000000000a'$$, '23514');

-- 0004: índice parcial das pendentes da outbox (ADR-012)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'ix_outbox_pending'
                  AND indexdef LIKE '%(occurred_at) WHERE (published_at IS NULL)%') THEN
    RAISE EXCEPTION 'ix_outbox_pending ausente ou diferente';
  END IF;
END $$;

-- inbox duplicada
INSERT INTO inbox_messages (consumer_name, message_id, payload_hash) VALUES ('c','m1',repeat('a',64));
SELECT pg_temp.expect_fail($$INSERT INTO inbox_messages (consumer_name, message_id, payload_hash) VALUES ('c','m1',repeat('a',64))$$, '23505');

ROLLBACK;
\echo 'SCHEMA CHECK: ALL PASSED'
