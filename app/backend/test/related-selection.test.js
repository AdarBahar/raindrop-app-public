// The selection rules for the bookmarks that are related by meaning (docs/ui-elements.md, section 4.4).
// The rules are in frontend/rules.js and run here as code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { pageScript } from './helpers/frontend.js';

const source = readFileSync(new URL('../../frontend/rules.js', import.meta.url), 'utf8');
const sandbox = {};
vm.runInNewContext(`${source}\nObject.assign(this, { wordRows, selectionHas, tickWordRows, wordTicks, rangeRows, relatedLevel, exactMatches });`, sandbox);
const { wordRows, selectionHas, tickWordRows, wordTicks, rangeRows, relatedLevel, exactMatches } = sandbox;

// A page of a text search: two direct hits and two hits by meaning, mixed in the order of the sort.
const rows = [{ id: 1, tags: [], match: 'words' }, { id: 8, tags: [], match: 'meaning' }, { id: 2, tags: ['a'], match: 'words' }, { id: 9, tags: [], match: 'meaning' }];
const related = new Set([8, 9]);

test('the direct hits of a page are the rows that are not hits by meaning', () => {
  assert.deepEqual([...wordRows(rows)].map((b) => b.id), [1, 2]);
  assert.deepEqual([...wordRows([{ id: 5, tags: [] }])].map((b) => b.id), [5]); // a list with no marks
  assert.deepEqual([...wordRows(rows.filter((b) => b.match === 'meaning'))], []);
});

test('with "all matching", a word match on each page is selected and a related bookmark is not', () => {
  const selected = new Map([[9, []]]); // ticked before "all matching"
  assert.equal(selectionHas(1, selected, true, related), true);
  assert.equal(selectionHas(77, selected, true, related), true); // a word match of another page
  assert.equal(selectionHas(8, selected, true, related), false);
  assert.equal(selectionHas(9, selected, true, related), false);
});

test('without "all matching", a related bookmark is selected only when the user ticked it', () => {
  const selected = new Map([[9, []]]);
  assert.equal(selectionHas(9, selected, false, related), true);
  assert.equal(selectionHas(8, selected, false, related), false);
  assert.equal(selectionHas(1, selected, false, related), false);
});

test('the step from "all matching" to single rows adds no related bookmark', () => {
  const selected = new Map();
  tickWordRows(selected, rows, 1);
  assert.deepEqual([...selected.keys()], [2]);
});

test('a ticked related bookmark does not count for the offer of "all matching"', () => {
  assert.equal(wordTicks(new Map([[1, []], [2, []], [9, []]]), related), 2);
  assert.equal(wordTicks(new Map([[8, []], [9, []]]), related), 0);
});

// The sequence of the review: tick a row, "Clear selection", tick the page checkbox, "Select all N matching".
// The related cards stay on the page, so the page must still know them after "Clear selection".
test('"Clear selection" keeps the related bookmarks known, and only new filters forget them', () => {
  const script = pageScript();
  const clear = script.match(/function clearSelection\(\) \{[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(clear, /relatedIds/);
  assert.deepEqual(script.match(/relatedIds\.clear\(\)/g), ['relatedIds.clear()']);
  assert.match(script, /if \(asked !== listFilter\) relatedIds\.clear\(\);\n  listFilter = asked;/);
  assert.match(script, /pageInfo\.direct > wordTicks\(selected, relatedIds\)/);
  // After the sequence: the selection is empty, "all matching" is on, and the related rows are not selected.
  assert.equal(selectionHas(9, new Map(), true, related), false);
});

test('a Shift+click range with "all matching" has no related row', () => {
  assert.deepEqual([...rangeRows(rows, 0, 3, true, related)].map((b) => b.id), [1, 2]);
  assert.deepEqual([...rangeRows(rows, 1, 3, false, related)].map((b) => b.id), [8, 2, 9]); // the user ticked the range
});

test('"all matching" is the direct hits: its count and its offer use the count of the direct hits', () => {
  const script = pageScript();
  assert.match(script, /function selectionCount\(\) \{ return allMatching \? pageInfo\.direct : selected\.size; \}/);
  assert.match(script, /pageInfo = \{matched: d\.matched, direct: d\.direct \?\? d\.matched,/);
  assert.match(script, /pageInfo\.direct < pageInfo\.matched \? exactMatches\(pageInfo\.direct\)/);
  assert.match(script, /b\.match === 'meaning' \? relatedIds\.add\(b\.id\) : relatedIds\.delete\(b\.id\)/);
  assert.doesNotMatch(script, /relatedFrom|Relevance|relevance/);
});

test('the badge of a related bookmark shows a level, and an exact match is counted in correct English', () => {
  assert.equal(relatedLevel(0.61), 'Closely related');
  assert.equal(relatedLevel(0.58), 'Closely related');
  assert.equal(relatedLevel(0.555), 'Related');
  assert.equal(relatedLevel(0.5), 'Related');
  assert.equal(relatedLevel(0.49), 'Loosely related');
  assert.equal(exactMatches(1), '1 exact match');
  assert.equal(exactMatches(23), '23 exact matches');
  const script = pageScript();
  assert.match(script, />Exact match<\/span>/);
  assert.match(script, /\$\{relatedLevel\(b\.score \?\? 0\)\}<\/span>/);
  assert.match(script, /\(\$\{exactMatches\(d\.direct\)\}, \$\{d\.matched - d\.direct\} related\)/);
  assert.doesNotMatch(script, /Direct hit|By meaning|direct hit'/);
});

test('the count line ends with the order of the list, after the counts of the search by meaning', () => {
  const script = pageScript();
  assert.match(script, /const sortLabel = \$\('sort'\)\.selectedOptions\[0\]\?\.textContent \?\? '';/);
  const counts = script.indexOf("} related)`");
  const sorted = script.indexOf("` - sorted by ${sortLabel}`");
  const failed = script.indexOf('The search for related bookmarks is not available now.');
  assert.ok(counts > 0 && counts < sorted && sorted < failed);
  assert.match(script, /if \(d\.matched > 0 && !lastGroups && sortLabel\)/);
});

test('the page script uses these rules for each selection that is not row by row', () => {
  const script = pageScript();
  assert.match(script, /function isSelected\(id\) \{ return selectionHas\(id, selected, allMatching, relatedIds\); \}/);
  assert.match(script, /if \(allMatching\) tickWordRows\(selected, lastResults, id\);/);
  assert.doesNotMatch(script, /lastResults\.forEach\(b => selected\.(set|delete)/);
  assert.match(script, /\{ allMatching = true; forgetRelatedTicks\(\); renderSelection\(\); \}/);
  assert.match(script, /function forgetRelatedTicks\(\) \{\n  relatedIds\.forEach\(id => selected\.delete\(id\)\);\n  if \(relatedIds\.has\(lastSel\)\) lastSel = null;\n\}/);
  assert.match(script, /rangeRows\(lastResults, lo, hi, allMatching, relatedIds\)\.forEach\(b => selected\.set\(b\.id, b\.tags\)\);/);
  assert.doesNotMatch(script, /selected\.set\(lastResults\[i\]/);
});
