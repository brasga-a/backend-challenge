-- ADR-012 passo 2 (ADR-005 R7): o claim do publisher (`where published_at is null ... order by occurred_at limit 10`)
-- lê só as pendentes, já na ordem, em vez de ordenar o backlog inteiro em disco.
CREATE INDEX ix_outbox_pending ON outbox_messages (occurred_at) WHERE published_at IS NULL;
