// The index job of the semantic search (src/embed-index.js), with a store in memory and a stub for the model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { embedText, indexOn, indexUser, scheduleIndex } from '../src/embed-index.js';
import { embed as realEmbed, EmbedError } from '../src/embeddings.js';
import { disconnect } from '../src/oauth.js';
import { serialize } from '../src/util.js';

const USER = 'alice@example.test';
const item = (id, title, more = {}) => ({ _id: id, title, tags: [], collection: { $id: 10 }, ...more });
const collections = new Map([[-1, 'Unsorted'], [10, 'Work']]);

// A service with a store in memory. `sent` has the texts of each model call.
function setup(items) {
  const rows = new Map();
  const sent = [];
  const svc = {
    generations: new Map(),
    cache: new Map(),
    tokens: { access: 'x' },
    store: {
      getTokens: async () => svc.tokens,
      embeddingKeys: async () => new Map([...rows].map(([id, r]) => [id, { model: r.model, hash: r.hash }])),
      saveEmbeddings: async (user, model, entries) => {
        for (const e of entries) rows.set(e.id, { model, hash: e.hash, vector: e.vector });
      },
      deleteEmbeddings: async (user, ids) => ids.forEach((id) => rows.delete(id)),
    },
  };
  const c = { at: Date.now(), items, collections };
  svc.cache.set(USER, c);
  const embed = async (texts) => {
    sent.push(texts);
    return texts.map((t) => Float32Array.from([t.length]));
  };
  return { svc, c, rows, sent, embed };
}

// Run fn with other embeddings settings.
async function withSettings(settings, fn) {
  const saved = { ...config.embed };
  Object.assign(config.embed, settings);
  try {
    return await fn();
  } finally {
    Object.assign(config.embed, saved);
  }
}

test('embedText joins the fields that have text, and has no link and no "Unsorted"', () => {
  const full = { title: ' Title ', excerpt: 'Excerpt', note: 'Note', tags: ['a', 'b'], collection: { $id: 10 }, domain: 'example.com', link: 'https://example.com/secret-path' };
  assert.equal(embedText(full, collections), 'Title\nExcerpt\nNote\na, b\nWork\nexample.com');
  assert.equal(embedText({ title: 'Only', collection: { $id: -1 } }, collections), 'Only');
  assert.equal(embedText({ title: null, tags: [] }, collections), '');
});

test('the first run embeds each bookmark, and the second run embeds none', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one'), item(2, 'two'), item(3, 'three')]);
  await withSettings({ batch: 2, model: 'm1' }, async () => {
    assert.deepEqual(await indexUser(svc, USER, c, { embed }), { embedded: 3, deleted: 0, stopped: false });
    assert.deepEqual(sent, [['one\nWork', 'two\nWork'], ['three\nWork']]);
    assert.deepEqual([...rows.keys()], [1, 2, 3]);
    assert.equal(rows.get(1).model, 'm1');
    assert.deepEqual([...rows.get(3).vector], ['three\nWork'.length]);
    assert.deepEqual(await indexUser(svc, USER, c, { embed }), { embedded: 0, deleted: 0, stopped: false });
    assert.equal(sent.length, 2);
  });
});

test('a changed text gets a new vector, and a bookmark that is gone or has no text loses its vector', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one'), item(2, 'two'), item(3, 'three')]);
  await indexUser(svc, USER, c, { embed });
  sent.length = 0;
  c.items[0].note = 'a new note'; // a change in place, as a save makes it
  c.items[1] = { _id: 2, title: '', tags: [], collection: { $id: -1 } };
  c.items.pop();
  assert.deepEqual(await indexUser(svc, USER, c, { embed }), { embedded: 1, deleted: 2, stopped: false });
  assert.deepEqual(sent, [['one\na new note\nWork']]);
  assert.deepEqual([...rows.keys()], [1]);
});

test('another model embeds each bookmark again', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one'), item(2, 'two')]);
  await withSettings({ model: 'm1' }, () => indexUser(svc, USER, c, { embed }));
  await withSettings({ model: 'm2' }, async () => {
    assert.equal((await indexUser(svc, USER, c, { embed })).embedded, 2);
  });
  assert.equal(sent.length, 2);
  assert.deepEqual([...rows.values()].map((r) => r.model), ['m2', 'm2']);
});

test('a disconnect during a model call stores nothing and sends no more text', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one'), item(2, 'two'), item(3, 'three')]);
  const leave = async (texts) => {
    const vectors = await embed(texts);
    svc.generations.set(USER, 1); // the user disconnects while the model works
    return vectors;
  };
  await withSettings({ batch: 1 }, async () => {
    assert.deepEqual(await indexUser(svc, USER, c, { embed: leave }), { embedded: 0, deleted: 0, stopped: true });
  });
  assert.equal(rows.size, 0);
  assert.equal(sent.length, 1);
});

test('a user with no tokens gets no vector, and no vector is deleted', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one')]);
  await indexUser(svc, USER, c, { embed });
  svc.tokens = null; // Raindrop revoked the authorization
  c.items = [item(2, 'two')];
  sent.length = 0;
  assert.equal((await indexUser(svc, USER, c, { embed })).stopped, true);
  assert.deepEqual([...rows.keys()], [1]);
  assert.equal(sent.length, 0); // no text goes out for a user with no authorization
});

// Review round 1 of PR #155: the generation is read before the bookmarks load.
test('a disconnect during the load of the bookmarks sends no text and stores nothing', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one')]);
  svc.indexEmbeddings = true;
  // A load is in progress. The user disconnects before it ends, and the load still returns the old bookmarks.
  c.loading = (async () => {
    await null;
    svc.generations.set(USER, 1);
    return c;
  })();
  await withSettings({ token: 'dummy' }, async () => {
    assert.deepEqual(await scheduleIndex(svc, USER, { embed }), { embedded: 0, deleted: 0, stopped: true });
  });
  assert.equal(sent.length, 0);
  assert.equal(rows.size, 0);
  // The same rule for a caller of indexUser that gives the generation it read before the load.
  assert.equal((await indexUser(svc, USER, c, { embed, gen: 0 })).stopped, true);
  assert.equal(sent.length, 0);
});

// Review round 2 of PR #155: during a new connection, the generation is new and the cache is still old.
test('no run starts while the connection changes, and a run that started before it sends and stores nothing', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'old account')]);
  svc.indexEmbeddings = true;
  await withSettings({ token: 'dummy' }, async () => {
    // The callback holds its queue turn: the generation is new, the tokens are not saved yet, the cache is old.
    svc.generations.set(USER, 1);
    svc.changing = new Set([USER]);
    assert.equal(scheduleIndex(svc, USER, { embed }), null);
    assert.deepEqual(await indexUser(svc, USER, c, { embed }), { embedded: 0, deleted: 0, stopped: true });
    assert.equal(sent.length, 0);
    // The change ends, and a list request comes before the next run is allowed: a run starts again.
    svc.changing.delete(USER);
    assert.equal((await scheduleIndex(svc, USER, { embed })).embedded, 1);
  });
  assert.equal(rows.size, 1);
});

// Review round 3 of PR #155: a disconnect changes the generation, then deletes the tokens, then drops the
// cache. In between, the tokens and the cache exist, and only the generation of the cache shows the change.
test('a run that starts while a disconnect deletes the tokens sends no text', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one')]);
  svc.indexEmbeddings = true;
  c.gen = 0; // the cache was loaded under the old connection
  svc.generations.set(USER, 1); // the disconnect started; the token delete is still open
  await withSettings({ token: 'dummy' }, async () => {
    assert.deepEqual(await scheduleIndex(svc, USER, { embed }), { embedded: 0, deleted: 0, stopped: true });
    assert.deepEqual(await indexUser(svc, USER, c, { embed, gen: 1 }), { embedded: 0, deleted: 0, stopped: true });
  });
  assert.equal(sent.length, 0);
  assert.equal(rows.size, 0);
  // A cache of the connection that the user has now is indexed.
  c.gen = 1;
  assert.equal((await indexUser(svc, USER, c, { embed })).embedded, 1);
});

// Review round 4 of PR #155: a load that starts after the generation changed has the new generation. While
// the token delete is open, the tokens exist too. Only the leave marker shows that the user leaves.
test('no text goes out while a disconnect waits for its token delete, also for a fresh load', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'one')]);
  svc.indexEmbeddings = true;
  svc.refreshing = new Map();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  svc.store.deleteTokens = async () => {
    await held;
    svc.tokens = null;
  };
  await withSettings({ token: 'dummy', batch: 1 }, async () => {
    const leaving = disconnect(svc, USER); // the generation is 1 now, and the token delete is open
    c.gen = 1; // a fresh load ran after the generation changed, and it read the old bookmarks
    assert.notEqual(await svc.store.getTokens(USER), null);
    assert.equal(scheduleIndex(svc, USER, { embed }), null);
    assert.deepEqual(await indexUser(svc, USER, c, { embed }), { embedded: 0, deleted: 0, stopped: true });
    assert.equal(sent.length, 0);
    release();
    await leaving;
    // The marker is gone, and the tokens are gone with it.
    assert.equal(svc.leaving.size, 0);
    assert.deepEqual(await scheduleIndex(svc, USER, { embed }), { embedded: 0, deleted: 0, stopped: true });
  });
  assert.equal(sent.length, 0);
  assert.equal(rows.size, 0);
});

test('a disconnect that starts during a model call stops the next try and stores nothing', async () => {
  const { svc, c, rows, embed } = setup([item(1, 'one')]);
  svc.refreshing = new Map();
  c.gen = 0;
  svc.store.deleteTokens = async () => {
    svc.tokens = null;
  };
  let asked = [];
  const leave = async (texts, { keepGoing }) => {
    asked.push(keepGoing());
    const leaving = disconnect(svc, USER);
    asked.push(keepGoing()); // what the client asks before a retry
    await leaving;
    return embed(texts);
  };
  assert.deepEqual(await indexUser(svc, USER, c, { embed: leave }), { embedded: 0, deleted: 0, stopped: true });
  assert.deepEqual(asked, [true, false]);
  assert.equal(rows.size, 0);
});

test('a run that has the bookmarks of the old connection stores nothing after the cache was dropped', async () => {
  const { svc, c, rows, sent, embed } = setup([item(1, 'old account'), item(2, 'old too')]);
  // The model call is in progress when the new connection drops the cache. The generation that the run
  // has is the new one already, and the tokens of the new account exist.
  const replace = async (texts) => {
    const vectors = await embed(texts);
    svc.cache.delete(USER);
    return vectors;
  };
  await withSettings({ batch: 1 }, async () => {
    assert.deepEqual(await indexUser(svc, USER, c, { embed: replace }), { embedded: 0, deleted: 0, stopped: true });
  });
  assert.equal(rows.size, 0);
  assert.equal(sent.length, 1);
});

// Review round 1 of PR #155: a disconnect during the pause of a retry sends the text no second time.
test('a disconnect during a retry of the model call stops the request', async () => {
  const { svc, c, rows } = setup([item(1, 'one')]);
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    svc.generations.set(USER, 1); // the user disconnects while the endpoint answers 503
    return { status: 503, ok: false, text: async () => 'busy', body: null };
  };
  try {
    await withSettings({ token: 'dummy', endpoint: 'http://embed.invalid', retryWaitMs: 0 }, async () => {
      assert.deepEqual(await indexUser(svc, USER, c, { embed: realEmbed }), { embedded: 0, deleted: 0, stopped: true });
    });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(requests, 1);
  assert.equal(rows.size, 0);
});

test('an error of the model ends the run and keeps the vectors that were saved', async () => {
  const { svc, c, rows, embed } = setup([item(1, 'one'), item(2, 'two'), item(3, 'three')]);
  let calls = 0;
  const failing = async (texts) => {
    calls += 1;
    if (calls === 2) throw new Error('Embeddings request failed with 402: no credits');
    return embed(texts);
  };
  await withSettings({ batch: 1 }, async () => {
    await assert.rejects(indexUser(svc, USER, c, { embed: failing }), /no credits/);
    assert.deepEqual([...rows.keys()], [1]);
    // The next run embeds only the bookmarks that have no vector.
    assert.equal((await indexUser(svc, USER, c, { embed })).embedded, 2);
  });
});

test('the index is on only when the service turns it on and the token is set', async () => {
  await withSettings({ token: 'dummy' }, async () => {
    assert.equal(indexOn({ indexEmbeddings: true }), true);
    assert.equal(indexOn({}), false);
    assert.equal(scheduleIndex({}, USER), null);
  });
  await withSettings({ token: '' }, async () => {
    assert.equal(indexOn({ indexEmbeddings: true }), false);
    assert.equal(scheduleIndex({ indexEmbeddings: true }, USER), null);
  });
});

test('scheduleIndex runs one job at a time, waits between runs, and starts outside the queue turn', async () => {
  const { svc, rows, sent, embed } = setup([item(1, 'one')]);
  svc.indexEmbeddings = true;
  let clock = 1000;
  const opts = { embed, now: () => clock };
  await withSettings({ token: 'dummy', endpoint: 'http://embed.invalid', indexIntervalMs: 60000 }, async () => {
    // The caller holds the queue turn of the user. The job must not fail on its own queue turn.
    let run;
    await serialize(USER, async () => {
      run = scheduleIndex(svc, USER, opts);
      assert.equal(scheduleIndex(svc, USER, opts), run); // the second call starts no second job
    });
    assert.deepEqual(await run, { embedded: 1, deleted: 0, stopped: false });
    assert.equal(rows.size, 1);
    svc.cache.get(USER).items.push(item(2, 'two'));
    assert.equal(scheduleIndex(svc, USER, opts), null); // too soon
    clock += 60000;
    assert.equal((await scheduleIndex(svc, USER, opts)).embedded, 1);
    assert.equal(sent.length, 2);
  });
});

test('a failed run is logged without the text, and the next run waits for the retry time', async () => {
  const { svc, embed } = setup([item(1, 'one')]);
  svc.indexEmbeddings = true;
  let clock = 1000;
  // An endpoint can repeat its input in the error text. The log must not have it.
  const failing = async () => {
    throw new EmbedError('Embeddings request failed with 500: bad input "my private title"', 500);
  };
  const realError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args.join(' '));
  try {
    await withSettings({ token: 'dummy', indexRetryMs: 300000 }, async () => {
      assert.equal(await scheduleIndex(svc, USER, { embed: failing, now: () => clock }), null);
      assert.equal(logged[0], 'The embeddings index of alice@example.test failed: the embeddings endpoint answered with an error (status 500)');
      // Another error: the log has its name and its code only.
      const other = async () => {
        throw Object.assign(new TypeError('fetch failed for "my private title"'), { code: 'ECONNRESET' });
      };
      clock += 300000;
      await scheduleIndex(svc, USER, { embed: other, now: () => clock });
      assert.equal(logged[1], 'The embeddings index of alice@example.test failed: TypeError (code ECONNRESET)');
      clock += 299999;
      assert.equal(scheduleIndex(svc, USER, { embed, now: () => clock }), null);
      clock += 1;
      assert.equal((await scheduleIndex(svc, USER, { embed, now: () => clock })).embedded, 1);
    });
  } finally {
    console.error = realError;
  }
});

// Without the stored copy, a disconnect and a revoke still delete the vectors when the index is on.
async function disconnectCalls(indexEmbeddings) {
  const { createApp } = await import('../src/server.js');
  const calls = [];
  const svc = {
    indexEmbeddings,
    cache: new Map(), profiles: new Map(), generations: new Map(), states: new Map(), refreshing: new Map(),
    store: {
      getTokens: async () => null,
      deleteTokens: async () => calls.push('deleteTokens'),
      deleteBookmarkStore: async (id) => calls.push(`deleteBookmarkStore:${id}`),
    },
  };
  const app = createApp(svc);
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${app.address().port}/api/disconnect`, {
      method: 'POST',
      headers: { 'x-admintools-email': USER, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      body: '{}',
    });
    assert.equal(res.status, 200);
    svc.onRevoked(USER);
    await serialize(USER, async () => {}); // the delete of the revoke runs in a queue turn
  } finally {
    await new Promise((resolve) => app.close(resolve));
  }
  return calls.filter((c) => c.startsWith('deleteBookmarkStore'));
}

test('a disconnect and a revoke delete the vectors when the index is on, without the stored copy', async () => {
  assert.equal(config.bookmarkStore, false);
  await withSettings({ token: 'dummy' }, async () => {
    assert.deepEqual(await disconnectCalls(true), [`deleteBookmarkStore:${USER}`, `deleteBookmarkStore:${USER}`]);
    assert.deepEqual(await disconnectCalls(false), []);
  });
  await withSettings({ token: '' }, async () => {
    assert.deepEqual(await disconnectCalls(true), []);
  });
});
