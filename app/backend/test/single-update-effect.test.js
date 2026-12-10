import { test } from 'node:test';
import assert from 'node:assert/strict';
import { singleUpdateEffect } from '../src/effects.js';

test('a single update that returned the bookmark gives an upsert of that object', () => {
  const res = { item: { _id: 7, title: 'A', tags: ['x'] } };
  assert.deepEqual(singleUpdateEffect(res, 7, { collectionId: 3, tags: ['y'] }), { type: 'upsert', item: res.item });
});

test('a single update without the bookmark, or with another bookmark, gives an update with the fields', () => {
  const fields = { collectionId: 3, tags: ['y'], note: 'n' };
  assert.deepEqual(singleUpdateEffect({}, 7, fields), { type: 'update', ids: [7], ...fields });
  assert.deepEqual(singleUpdateEffect(null, 7, fields), { type: 'update', ids: [7], ...fields });
  assert.deepEqual(singleUpdateEffect({ item: { _id: 8 } }, 7, fields), { type: 'update', ids: [7], ...fields });
});
