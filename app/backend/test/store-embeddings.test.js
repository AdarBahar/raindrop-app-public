// The stored embedding vectors (migration 006). Needs the test database.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestSchema, dropTestSchema, SKIP_REASON, TEST_URL } from './helpers/db.js';

const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const vec = (...values) => Float32Array.from(values);
const plain = (map) => [...map].sort(([a], [b]) => a - b).map(([id, v]) => [id, v instanceof Float32Array ? [...v] : v]);

describe('embedding store', { skip: SKIP_REASON }, () => {
  let store;
  let schema;

  before(async () => {
    schema = await createTestSchema();
    const { openStore } = await import('../src/store.js');
    store = openStore({ url: TEST_URL, schema });
  });

  after(async () => {
    await store.close();
    await dropTestSchema(schema);
  });

  test('vectors come back equal, for the user and the model that they belong to', async () => {
    await store.saveEmbeddings(ALICE, 'model-a', [
      { id: 1, hash: 'h1', vector: vec(0.5, -1.25, 3) },
      { id: 2, hash: 'h2', vector: vec(1e-20, 1e20, 0) },
    ]);
    await store.saveEmbeddings(BOB, 'model-a', [{ id: 1, hash: 'hb', vector: vec(9, 9, 9) }]);

    const vectors = await store.embeddings(ALICE, 'model-a');
    assert.ok(vectors.get(1) instanceof Float32Array);
    assert.deepEqual(plain(vectors), [[1, [...vec(0.5, -1.25, 3)]], [2, [...vec(1e-20, 1e20, 0)]]]);
    assert.deepEqual(plain(await store.embeddings(BOB, 'model-a')), [[1, [9, 9, 9]]]);
    assert.equal((await store.embeddings(ALICE, 'model-b')).size, 0);
    assert.deepEqual(plain(await store.embeddingKeys(ALICE)), [[1, { model: 'model-a', hash: 'h1' }], [2, { model: 'model-a', hash: 'h2' }]]);
  });

  test('a second save replaces the model, the hash and the vector of a bookmark', async () => {
    const user = 'replace@example.test';
    await store.saveEmbeddings(user, 'model-a', [{ id: 1, hash: 'old', vector: vec(1, 2) }, { id: 2, hash: 'keep', vector: vec(3, 4) }]);
    await store.saveEmbeddings(user, 'model-b', [{ id: 1, hash: 'new', vector: vec(5, 6, 7) }]);
    assert.deepEqual(plain(await store.embeddingKeys(user)), [[1, { model: 'model-b', hash: 'new' }], [2, { model: 'model-a', hash: 'keep' }]]);
    assert.deepEqual(plain(await store.embeddings(user, 'model-b')), [[1, [5, 6, 7]]]);
    assert.deepEqual(plain(await store.embeddings(user, 'model-a')), [[2, [3, 4]]]);
  });

  test('a save of more vectors than one statement holds stores all of them', async () => {
    const user = 'many@example.test';
    const entries = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, hash: `h${i}`, vector: vec(i, i + 0.5) }));
    await store.saveEmbeddings(user, 'model-a', entries);
    const vectors = await store.embeddings(user, 'model-a');
    assert.equal(vectors.size, 450);
    assert.deepEqual([...vectors.get(450)], [449, 449.5]);
  });

  test('a vector that is a view on a larger buffer stores only its own numbers', async () => {
    const user = 'view@example.test';
    const all = vec(1, 2, 3, 4);
    await store.saveEmbeddings(user, 'model-a', [{ id: 1, hash: 'h', vector: all.subarray(1, 3) }]);
    assert.deepEqual(plain(await store.embeddings(user, 'model-a')), [[1, [2, 3]]]);
  });

  test('bad input is refused and stores nothing', async () => {
    const user = 'bad@example.test';
    const good = { id: 1, hash: 'h', vector: vec(1) };
    const other = { ...good, id: 2 };
    const bad = [
      [{ ...other, id: '2' }, /valid bookmark ID/],
      [{ ...other, hash: '' }, /text hash/],
      [{ ...other, vector: [1, 2] }, /Float32Array/],
      [{ ...other, vector: vec() }, /Float32Array/],
      [{ ...other, vector: vec(1, NaN) }, /Float32Array/],
    ];
    for (const [entry, message] of bad) await assert.rejects(store.saveEmbeddings(user, 'model-a', [good, entry]), message);
    await assert.rejects(store.saveEmbeddings(user, '', [good]), /model has no name/);
    assert.equal((await store.embeddingKeys(user)).size, 0);
    await store.saveEmbeddings(user, 'model-a', []);
  });

  // Review round 1 of PR #154: a bookmark that is in the list two times is refused before the first write,
  // also when the two copies are in different groups or in a later group.
  test('a bookmark that is in the list two times is refused and stores nothing', async () => {
    const user = 'twice@example.test';
    const entries = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, hash: `h${i}`, vector: vec(i) }));
    for (const [at, id] of [[1, 1], [300, 1], [449, 449]]) {
      const list = entries.map((e, i) => (i === at ? { ...e, id } : e));
      await assert.rejects(store.saveEmbeddings(user, 'model-a', list), new RegExp(`bookmark ${id} is in the list of embeddings two times`));
      assert.equal((await store.embeddingKeys(user)).size, 0);
    }
  });

  test('the database refuses bytes that are not whole 32-bit numbers', async () => {
    await assert.rejects(
      store.pool.query("INSERT INTO bookmark_embeddings (user_id, raindrop_id, model, text_hash, vector) VALUES ('x', 1, 'm', 'h', '\\x010203')"),
      /check constraint/,
    );
  });

  test('deleteEmbeddings removes the named bookmarks of one user only', async () => {
    for (const user of ['del-a@example.test', 'del-b@example.test']) {
      await store.saveEmbeddings(user, 'model-a', [1, 2, 3].map((id) => ({ id, hash: 'h', vector: vec(id) })));
    }
    await store.deleteEmbeddings('del-a@example.test', [1, 3, 99]);
    await store.deleteEmbeddings('del-a@example.test', []);
    assert.deepEqual([...(await store.embeddingKeys('del-a@example.test')).keys()], [2]);
    assert.equal((await store.embeddingKeys('del-b@example.test')).size, 3);
  });

  test('deleteUserData and deleteBookmarkStore remove the vectors of that user only', async () => {
    const users = ['wipe-a@example.test', 'wipe-b@example.test', 'wipe-c@example.test'];
    for (const user of users) {
      await store.ensureUser(user);
      await store.saveEmbeddings(user, 'model-a', [{ id: 1, hash: 'h', vector: vec(1) }]);
    }
    await store.deleteUserData(users[0]);
    await store.deleteBookmarkStore(users[1]);
    assert.equal((await store.embeddingKeys(users[0])).size, 0);
    assert.equal((await store.embeddingKeys(users[1])).size, 0);
    assert.equal((await store.embeddingKeys(users[2])).size, 1);
  });

  test('a user with vectors and no tokens is an orphan', async () => {
    const user = 'orphan@example.test';
    await store.ensureUser(user);
    await store.saveEmbeddings(user, 'model-a', [{ id: 1, hash: 'h', vector: vec(1) }]);
    assert.ok((await store.listStoreOrphans()).includes(user));
    await store.deleteBookmarkStore(user);
    assert.ok(!(await store.listStoreOrphans()).includes(user));
  });
});
