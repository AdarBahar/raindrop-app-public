// The semantic part of the search (src/semantic.js and src/listing.js), with stored vectors in memory and
// a stub for the model. No test sends a request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { matchAll, meta, search } from '../src/bookmarks.js';
import { forget } from '../src/library.js';
import { disconnect } from '../src/oauth.js';
import { semanticScores } from '../src/semantic.js';

const USER = 'u';
const DAY = 24 * 3600 * 1000;
const item = (id, title, days, folder = 10) => ({
  _id: id, title, link: `https://x.example/${id}`, domain: 'x.example', tags: [], collection: { $id: folder },
  created: new Date(Date.now() - days * DAY).toISOString(),
});
// The search text of the tests is "cooking". Its vector is [1, 0]. The score of a bookmark is the cosine.
const items = [
  item(1, 'Cooking at home', 1), // has the word, score 0.6
  item(2, 'Fast cooking', 2), // has the word, score 1
  item(3, 'Recipes for dinner', 3), // related, score 0.9
  item(4, 'Kitchen tools', 4, 20), // related, score 0.8, in the other folder
  item(5, 'Tax forms', 5), // not related, score 0.1
  item(6, 'Cooking with no vector', 6), // has the word, no vector
  item(7, 'Bread', 7), // related, score 0.7
];
const stored = new Map([
  [1, [0.6, 0.8]], [2, [2, 0]], [3, [0.9, Math.sqrt(1 - 0.81)]], [4, [0.8, 0.6]], [5, [0.1, Math.sqrt(0.99)]],
  [7, [0.7, Math.sqrt(0.51)]],
].map(([id, v]) => [id, Float32Array.from(v)]));

// A service with a fresh cache, the stored vectors and a model stub. `calls` has each model call.
function setup({ fail = false, on = true } = {}) {
  const calls = [];
  const svc = {
    indexEmbeddings: on,
    tokens: { access: 'x' },
    refreshing: new Map(),
    generations: new Map(),
    cache: new Map(),
    profiles: new Map(),
    reads: 0,
    store: {
      keptDuplicates: () => [], newItems: () => new Set(), visits: () => new Map(),
      getTokens: async () => svc.tokens,
      embeddings: async () => {
        svc.reads += 1;
        return stored;
      },
    },
    embed: async (texts, opts) => {
      calls.push({ texts, opts });
      if (fail) throw new Error('secret text of the endpoint');
      return texts.map(() => Float32Array.from([3, 0]));
    },
  };
  svc.cache.set(USER, { at: Date.now(), gen: 0, items, collections: new Map([[-1, 'Unsorted'], [10, 'Food'], [20, 'Home']]), progress: { loaded: 0, total: 0 }, loading: null });
  return { svc, calls };
}

// Run fn with an embeddings token, so the semantic search is on. The limits of a related bookmark are wide
// here (a score from 0.5, any distance from the best score). The tests of the limits set their own.
async function withToken(fn, settings = {}) {
  const saved = { ...config.embed };
  Object.assign(config.embed, { endpoint: 'http://embed.invalid', token: 'dummy', model: 'test-model', minScore: 0.5, relatedMargin: 2 }, settings);
  try {
    return await fn();
  } finally {
    Object.assign(config.embed, saved);
  }
}

const ids = (list) => list.map((r) => r.id);

const marks = (list) => list.map((r) => [r.id, r.match, r.score === null ? null : Math.round(r.score * 100)]);

test('a text search has the direct hits and the hits by meaning in one list, in the order of the sort', () => withToken(async () => {
  const { svc, calls } = setup();
  const found = await search(svc, USER, { q: ' Cooking ' });
  // Newest first. "Tax forms" (5) is below the limit. Each result has its mark and its score.
  assert.deepEqual(marks(found.results), [[1, 'words', 60], [2, 'words', 100], [3, 'meaning', 90], [4, 'meaning', 80], [6, 'words', null], [7, 'meaning', 70]]);
  assert.equal(found.matched, 6);
  assert.equal(found.direct, 3);
  assert.equal(found.presets.all, 6);
  assert.equal(found.semantic, 'on');
  assert.equal(found.related, undefined);
  assert.deepEqual(calls.map((c) => c.texts), [['Cooking']]);
  assert.equal(calls[0].opts.tries, 1);
  assert.equal(calls[0].opts.timeoutMs, config.embed.queryTimeoutMs);
  assert.equal(calls[0].opts.keepGoing(), true);
  // Each sort has the same bookmarks.
  assert.deepEqual(ids((await search(svc, USER, { q: 'cooking', sort: 'oldest' })).results), [7, 6, 4, 3, 2, 1]);
  assert.deepEqual(ids((await search(svc, USER, { q: 'cooking', sort: 'az' })).results), [7, 1, 6, 2, 4, 3]);
  // The old sort "relevance" is now an unknown value: newest first.
  assert.deepEqual(ids((await search(svc, USER, { q: 'cooking', sort: 'relevance' })).results), [1, 2, 3, 4, 6, 7]);
}));

test('the hits by meaning are in the pages and in the date counts', () => withToken(async () => {
  const { svc } = setup();
  const first = await search(svc, USER, { q: 'cooking', pageSize: '25', tz: 'UTC' });
  assert.equal(first.pages, 1);
  // The last 7 days start at midnight 6 days before today, so the bookmark 7 (7 days old) is not in them.
  const recent = await search(svc, USER, { q: 'cooking', preset: 'last7', tz: 'UTC' });
  assert.deepEqual(marks(recent.results).map((m) => m.slice(0, 2)), [[1, 'words'], [2, 'words'], [3, 'meaning'], [4, 'meaning'], [6, 'words']]);
  assert.equal(recent.presets.all, 6); // the date tabs count the hits by meaning too
  assert.equal(recent.presets.last7, 5);
  assert.equal(recent.matched, 5);
  assert.equal(recent.direct, 3);
}));

test('the other filters apply to the hits by meaning', () => withToken(async () => {
  const { svc } = setup();
  assert.deepEqual(marks((await search(svc, USER, { q: 'cooking', collection: '20' })).results), [[4, 'meaning', 80]]);
  assert.deepEqual((await search(svc, USER, { q: 'cooking', tags: 'x' })).results, []);
}));

// The scores: word matches 1 (0.6), 2 (1) and 6 (none); the others 3 (0.9), 4 (0.8), 7 (0.7), 5 (0.1).
const meaning = (found) => found.results.filter((r) => r.match === 'meaning').map((r) => r.id);

test('a hit by meaning is near the best score of the search', () => withToken(async () => {
  const { svc } = setup();
  // The best score is 1, from a direct hit. Only a score from 0.85 is near it.
  assert.deepEqual(meaning(await search(svc, USER, { q: 'cooking' })), [3]);
  // In the folder 20, the best score is 0.8, from the bookmark itself.
  assert.deepEqual(meaning(await search(svc, USER, { q: 'cooking', collection: '20' })), [4]);
}, { relatedMargin: 0.15 }));

test('with no direct hit, the best hit by meaning sets the level', () => withToken(async () => {
  const { svc } = setup();
  svc.cache.get(USER).items = items.filter((i) => ![1, 2, 6].includes(i._id));
  const found = await search(svc, USER, { q: 'cooking' });
  assert.equal(found.direct, 0);
  assert.equal(found.matched, 2);
  assert.deepEqual(meaning(found), [3, 4]); // 0.9 and 0.8; 0.7 is more than 0.15 below 0.9
}, { relatedMargin: 0.15 }));

test('a score below minScore is never a hit by meaning, also when it is the best one', () => withToken(async () => {
  const { svc } = setup();
  svc.cache.get(USER).items = items.filter((i) => i._id === 5); // score 0.1
  assert.deepEqual((await search(svc, USER, { q: 'cooking' })).results, []);
  svc.cache.get(USER).items = items.filter((i) => [5, 7].includes(i._id)); // 0.1 and 0.7
  assert.deepEqual(meaning(await search(svc, USER, { q: 'cooking' })), [7]);
}, { minScore: 0.45, relatedMargin: 2 }));

test('the date filter does not change which bookmarks are hits by meaning', () => withToken(async () => {
  const { svc } = setup();
  // With all dates, the best score is 1 (bookmark 2), and 3 is the only hit by meaning. A date filter that
  // hides the bookmark 2 does not make 4 or 7 a hit: the date tabs must agree with the list of all dates.
  const old = await search(svc, USER, { q: 'cooking', preset: 'custom', to: new Date(Date.now() - 2.5 * DAY).toISOString().slice(0, 10), tz: 'UTC' });
  assert.deepEqual(meaning(old), [3]);
  assert.equal(old.presets.all, 4); // 1, 2, 6 and 3
}, { relatedMargin: 0.15 }));

test('at most relatedMax hits by meaning, the nearest ones', () => withToken(async () => {
  const { svc } = setup();
  assert.deepEqual(meaning(await search(svc, USER, { q: 'cooking' })), [3, 4]);
}, { relatedMax: 2 }));

test('the model gets no call without a search text or in the duplicate view', () => withToken(async () => {
  const { svc, calls } = setup();
  for (const params of [{}, { sort: 'az' }, { q: 'cooking', status: 'dupes' }]) {
    const found = await search(svc, USER, params);
    assert.equal(found.semantic, undefined);
    assert.equal(found.direct, undefined);
    assert.ok(found.results.every((r) => r.match === undefined && r.score === undefined));
  }
  assert.equal(calls.length, 0);
}));

test('a bulk action on all matching bookmarks has the direct hits only, and makes no model call', () => withToken(async () => {
  const { svc, calls } = setup();
  const all = await matchAll(svc, USER, { q: 'cooking' });
  assert.deepEqual(ids(all.results).sort(), [1, 2, 6]);
  assert.ok(all.results.every((r) => r.match === undefined));
  assert.equal(calls.length, 0);
  // The list of the same filters has the same direct hits, so its count `direct` is the count of the action.
  assert.equal((await search(svc, USER, { q: 'cooking' })).direct, 3);
}));

test('when the model fails, the search has the direct hits only, and the log has no text of the endpoint', () => withToken(async () => {
  const { svc } = setup({ fail: true });
  const lines = [];
  const realError = console.error;
  console.error = (...args) => lines.push(args.join(' '));
  let found;
  try {
    found = await search(svc, USER, { q: 'cooking' });
  } finally {
    console.error = realError;
  }
  assert.deepEqual(ids(found.results), [1, 2, 6]);
  assert.ok(found.results.every((r) => r.match === undefined));
  assert.equal(found.direct, 3);
  assert.equal(found.semantic, 'failed');
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /secret|cooking/);
}));

test('without the index, the search has no semantic part', () => withToken(async () => {
  const { svc, calls } = setup({ on: false });
  const found = await search(svc, USER, { q: 'cooking' });
  assert.deepEqual(ids(found.results), [1, 2, 6]);
  assert.equal(found.semantic, undefined);
  assert.equal(calls.length, 0);
  assert.equal((await meta(svc, USER, 'UTC')).semantic, false);
  assert.equal((await meta(setup().svc, USER, 'UTC')).semantic, true);
}));

test('the same search text makes one model call, and the stored vectors are read one time', () => withToken(async () => {
  const { svc, calls } = setup();
  await search(svc, USER, { q: 'cooking' });
  await search(svc, USER, { q: 'cooking', sort: 'az', collection: '20' });
  assert.equal(calls.length, 1);
  assert.equal(svc.reads, 1);
  // The key of the kept vector is a hash, so the search text is not in memory.
  assert.deepEqual([...svc.queryVectors.keys()], [USER]);
  assert.ok([...svc.queryVectors.get(USER).keys()].every((key) => /^[0-9a-f]{64}$/.test(key)));
  await search(svc, USER, { q: 'bread' });
  assert.equal(calls.length, 2);
  assert.equal(svc.queryVectors.get(USER).size, 2);
}));

const cacheOf = (svc) => svc.cache.get(USER);

test('a disconnect drops the stored vectors and the vectors of the search texts from memory', () => withToken(async () => {
  const { svc, calls } = setup();
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  assert.ok(svc.vectorCache.has(USER));
  assert.ok(svc.queryVectors.has(USER));
  const c = cacheOf(svc);
  forget(svc, USER);
  assert.equal(svc.vectorCache.has(USER), false);
  assert.equal(svc.queryVectors.has(USER), false);
  // The search of the old connection sends nothing more: its cache object is gone.
  assert.equal(await semanticScores(svc, USER, 'cooking', c), null);
  assert.equal(calls.length, 1);
}));

test('the vector of a search text of one user is not used for another user, and it has a time limit', () => withToken(async () => {
  const { svc, calls } = setup();
  let time = 1000;
  const now = () => time;
  svc.cache.set('v', { ...cacheOf(svc) });
  await semanticScores(svc, USER, 'cooking', cacheOf(svc), { now });
  await semanticScores(svc, 'v', 'cooking', svc.cache.get('v'), { now });
  assert.equal(calls.length, 2);
  time += config.embed.queryCacheMs;
  await semanticScores(svc, USER, 'cooking', cacheOf(svc), { now });
  assert.equal(calls.length, 3);
  assert.equal(svc.queryVectors.get(USER).size, 1);
}));

test('the vector of a search text leaves the memory at its time limit, with no later search', () => withToken(async () => {
  const { svc } = setup();
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  await semanticScores(svc, USER, 'bread', cacheOf(svc));
  assert.equal(svc.queryVectors.get(USER).size, 2);
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(svc.queryVectors.has(USER), false); // the empty list of the user is gone too
}, { queryCacheMs: 20 }));

// The end of a disconnect: the token delete is complete and the leave marker is gone, but the route did not
// drop the cache object yet. The cache is from a fresh load, so it has the new generation.
test('no search text goes to the model when the tokens are gone and the cache is still there', () => withToken(async () => {
  const { svc, calls } = setup();
  let release;
  svc.store.deleteTokens = () => new Promise((done) => { release = () => { svc.tokens = null; done(); }; });
  const leaving = disconnect(svc, USER);
  await Promise.resolve();
  const c = { ...cacheOf(svc), gen: svc.generations.get(USER) }; // a fresh load during the token delete
  svc.cache.set(USER, c);
  assert.equal(await semanticScores(svc, USER, 'cooking', c), null); // the leave marker is on
  release();
  await leaving;
  assert.equal(svc.leaving?.has(USER) ?? false, false);
  assert.equal(await semanticScores(svc, USER, 'cooking', c), null);
  assert.equal(calls.length, 0);
}));

test('an entry that was removed is not held by its timer', () => withToken(async () => {
  const { svc } = setup();
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  forget(svc, USER);
  svc.cache.set(USER, { at: Date.now(), gen: 0, items, collections: new Map() });
  await new Promise((done) => setTimeout(done, 10));
  await semanticScores(svc, USER, 'bread', cacheOf(svc)); // a new entry, after the delete
  await new Promise((done) => setTimeout(done, 25));
  assert.equal(svc.queryVectors.get(USER).size, 1); // the timer of the old entry did not remove the new one
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(svc.queryVectors.has(USER), false);
}, { queryCacheMs: 50 }));

test('no search text goes to the model after the connection changed', () => withToken(async () => {
  for (const change of [
    (svc) => svc.generations.set(USER, 1), // a disconnect, a data delete or a new connection
    (svc) => { svc.changing = new Set([USER]); }, // a new connection in progress
    (svc) => { svc.leaving = new Map([[USER, 1]]); }, // a token delete in progress
    (svc) => svc.cache.set(USER, { ...svc.cache.get(USER) }), // a new load
  ]) {
    const { svc, calls } = setup();
    const c = cacheOf(svc);
    change(svc);
    assert.equal(await semanticScores(svc, USER, 'cooking', c), null);
    assert.equal(calls.length, 0);
  }
}));

test('a change of the connection during the model call gives no scores and keeps nothing in memory', () => withToken(async () => {
  const { svc } = setup();
  const c = cacheOf(svc);
  svc.embed = async (texts) => {
    svc.generations.set(USER, 1); // "Delete my data" during the call
    forget(svc, USER);
    return texts.map(() => Float32Array.from([1, 0]));
  };
  assert.equal(await semanticScores(svc, USER, 'cooking', c), null);
  assert.equal(svc.queryVectors.has(USER), false);
  assert.equal(svc.vectorCache?.has(USER) ?? false, false);
  assert.equal(svc.reads, 0);
}));

test('a change of the connection during the read of the vectors gives no scores and keeps nothing in memory', () => withToken(async () => {
  const { svc } = setup();
  const c = cacheOf(svc);
  svc.store.embeddings = async () => {
    svc.generations.set(USER, 1);
    return stored;
  };
  assert.equal(await semanticScores(svc, USER, 'cooking', c), null);
  assert.equal(svc.vectorCache.has(USER), false);
}));

test('a new generation reads the stored vectors again', () => withToken(async () => {
  const { svc } = setup();
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  assert.equal(svc.reads, 1);
  svc.generations.set(USER, 1);
  svc.cache.set(USER, { ...cacheOf(svc), gen: 1 });
  await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  assert.equal(svc.reads, 2);
}));

test('the scores are the cosine, and a vector of another length is ignored', () => withToken(async () => {
  const { svc } = setup();
  svc.store.embeddings = async () => new Map([[1, Float32Array.from([0, 5])], [2, Float32Array.from([1, 2, 3])], [3, Float32Array.from([0, 0])]]);
  const scores = await semanticScores(svc, USER, 'cooking', cacheOf(svc));
  assert.deepEqual([...scores], [[1, 0]]);
  assert.equal(await semanticScores(svc, USER, '   ', cacheOf(svc)), null);
}));
