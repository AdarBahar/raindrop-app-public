import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate, buildSet, pick } from '../scripts/suggest-sample.mjs';

// 60 bookmarks in three folders (30, 20, 9) and one in Unsorted.
const items = [
  ...Array.from({ length: 30 }, (_, i) => ({ _id: 100 + i, title: `a${i}`, collection: { $id: 1 }, tags: ['x'] })),
  ...Array.from({ length: 20 }, (_, i) => ({ _id: 200 + i, title: `b${i}`, collection: { $id: 2 }, tags: ['y', 'x'] })),
  ...Array.from({ length: 9 }, (_, i) => ({ _id: 300 + i, title: `c${i}`, collection: { $id: 3 } })),
  { _id: 400, title: 'u', collection: { $id: -1 } },
];
const old = { bookmarks: [{ _id: 100 }, { _id: 200 }], gate: { minPredicted: 8, minRecall: 0.5 }, profile: [{ id: 1, name: 'p' }] };

test('the same seed gives the same set, and another seed gives another set', () => {
  const ids = (seed) => pick(items, new Set(), 20, seed).map((b) => b._id);
  assert.deepEqual(ids(7), ids(7));
  assert.notDeepEqual(ids(7), ids(8));
});

test('no bookmark of the old set is picked', () => {
  const picked = pick(items, new Set([100, 200, 300]), 57, 1).map((b) => b._id);
  assert.equal(picked.length, 57);
  for (const id of [100, 200, 300]) assert.ok(!picked.includes(id));
});

test('each folder gives at least one bookmark, and the rest follows the folder sizes', () => {
  const take = allocate(new Map([[1, 30], [2, 20], [3, 9], [-1, 1]]), 20);
  assert.equal([...take.values()].reduce((a, b) => a + b, 0), 20);
  assert.equal(take.get(-1), 1);
  assert.ok(take.get(1) > take.get(2) && take.get(2) > take.get(3) && take.get(3) >= 1);
});

test('a size larger than the library gives the whole library once', () => {
  assert.equal(pick(items, new Set(), 500, 1).length, items.length);
});

test('a size smaller than the number of folders takes one bookmark from the largest folders', () => {
  const take = allocate(new Map([[1, 30], [2, 20], [3, 9], [-1, 1]]), 2);
  assert.deepEqual([take.get(1), take.get(2), take.get(3), take.get(-1)], [1, 1, 0, 0]);
});

test('the new set has empty labels, the library folders and tags, and the profile and gate of the old set', () => {
  const set = buildSet([{ _id: 1, title: 'A' }, { _id: 2, title: 'B' }, { _id: 3, title: 'C' }], items, old, 10, 3);
  assert.equal(set.bookmarks.length, 10);
  assert.deepEqual(set.folders, [[1, 'A'], [2, 'B'], [3, 'C']]);
  assert.deepEqual(set.knownTags, ['x', 'y']);
  assert.deepEqual(set.gate, old.gate);
  assert.deepEqual(set.profile, old.profile);
  for (const b of set.bookmarks) {
    assert.equal(b.rightFolder, '');
    // No key: the label page shows the entry box as not labelled. An empty array means "No entry fits".
    assert.ok(!('rightEntries' in b));
    assert.ok(Number.isInteger(b.collection));
    assert.equal(b.currentFolder, b.collection === -1 ? 'Unsorted' : ['A', 'B', 'C'][b.collection - 1]);
  }
  assert.equal(set.sample.excluded, 2);
});
