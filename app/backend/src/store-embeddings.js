// The stored embedding vectors of the bookmarks (migration 006). See src/store.js and src/embeddings.js.
// Nothing here takes a queue. The caller owns the queue turn (docs/bookmark-store-plan.md, section 3).

// Rows go to the database in groups of this size, so one statement stays small. A vector of 1,024 numbers
// is 4 KB as bytes and 8 KB as the hex text that goes to the database.
const BATCH_SIZE = 200;

// A vector as bytes: 32-bit floats, little-endian. All the machines of this app are little-endian.
function toBytes(vector) {
  if (!(vector instanceof Float32Array) || vector.length === 0 || !vector.every(Number.isFinite)) {
    throw new Error('An embedding vector must be a Float32Array of finite numbers.');
  }
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

// The bytes as a vector. The bytes are copied, because a database buffer can start at any offset.
function toVector(bytes) {
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

// q runs one query.
export function embeddingOps(q) {
  return {
    // What is stored for each bookmark of one user: a Map of the bookmark ID to { model, hash }.
    // The index job compares it with the bookmarks to find the vectors that are missing or old.
    async embeddingKeys(userId) {
      const { rows } = await q('SELECT raindrop_id, model, text_hash FROM bookmark_embeddings WHERE user_id = $1', [userId]);
      return new Map(rows.map((r) => [Number(r.raindrop_id), { model: r.model, hash: r.text_hash }]));
    },

    // The vectors of one user that one model made: a Map of the bookmark ID to a Float32Array.
    async embeddings(userId, model) {
      const { rows } = await q('SELECT raindrop_id, vector FROM bookmark_embeddings WHERE user_id = $1 AND model = $2', [userId, model]);
      return new Map(rows.map((r) => [Number(r.raindrop_id), toVector(r.vector)]));
    },

    // Store the vectors of some bookmarks. entries is a list of { id, hash, vector }. A bookmark has one
    // vector: a second save replaces the model, the hash and the vector.
    // All the input is checked before the first write, so bad input stores nothing. A bookmark that is in
    // the list two times is refused: one statement cannot change a row two times, so the result would depend
    // on the group that each copy is in.
    // The groups are not in one transaction. If the database fails between two groups, the first groups
    // stay. Each row is complete, so this is safe: the caller saves the other vectors again.
    async saveEmbeddings(userId, model, entries) {
      if (!model) throw new Error('The embeddings model has no name.');
      const seen = new Set();
      for (const e of entries) {
        if (!Number.isSafeInteger(e?.id)) throw new Error('An embedding has no valid bookmark ID.');
        if (typeof e.hash !== 'string' || !e.hash) throw new Error('An embedding has no text hash.');
        if (seen.has(e.id)) throw new Error(`The bookmark ${e.id} is in the list of embeddings two times.`);
        seen.add(e.id);
      }
      const bytes = entries.map((e) => toBytes(e.vector));
      for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        const part = entries.slice(i, i + BATCH_SIZE);
        await q(
          `INSERT INTO bookmark_embeddings (user_id, raindrop_id, model, text_hash, vector)
           SELECT $1, x.id, $2, x.hash, x.vector
           FROM unnest($3::bigint[], $4::text[], $5::bytea[]) AS x(id, hash, vector)
           ON CONFLICT (user_id, raindrop_id) DO UPDATE SET
             model = EXCLUDED.model,
             text_hash = EXCLUDED.text_hash,
             vector = EXCLUDED.vector,
             updated_at = now()`,
          [userId, model, part.map((e) => e.id), part.map((e) => e.hash), bytes.slice(i, i + BATCH_SIZE)],
        );
      }
    },

    // Delete the vectors of some bookmarks of one user, for example bookmarks that are gone.
    async deleteEmbeddings(userId, ids) {
      if (ids.length === 0) return;
      await q('DELETE FROM bookmark_embeddings WHERE user_id = $1 AND raindrop_id = ANY($2::bigint[])', [userId, ids]);
    },
  };
}
