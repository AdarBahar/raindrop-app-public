-- The embedding vector of each bookmark of each user, for the semantic search. See src/embeddings.js.
-- A vector comes from the text of one bookmark, so it is personal data: it goes away with the stored copy
-- of the user (STORE_TABLES in src/store-bookmarks.js).
-- model is the embeddings model that made the vector. Vectors of two models cannot be compared.
-- text_hash is the SHA-256 (hex) of the text that was embedded. A different hash means the text changed.
-- vector holds 32-bit floats, 4 bytes each, little-endian. No extension is necessary.
-- This migration only adds a table, so a rollback to the previous release still works.
CREATE TABLE IF NOT EXISTS bookmark_embeddings (
  user_id TEXT NOT NULL,
  raindrop_id BIGINT NOT NULL,
  model TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  vector BYTEA NOT NULL CHECK (octet_length(vector) > 0 AND octet_length(vector) % 4 = 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, raindrop_id)
);

-- Give the runtime role its rights on the new table (see 003_bookmark_store.sql).
DO $$
DECLARE
  sch TEXT := current_schema();
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raindrop_app') THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO raindrop_app', sch);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %I.bookmark_embeddings TO raindrop_app', sch);
  END IF;
END
$$;
