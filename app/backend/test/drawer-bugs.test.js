// The drawer "Edit" while a suggestion runs (#105), and the selection after an apply from the review (#106).
// The functions come from the page script and run here with small stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { pageScript } from './helpers/frontend.js';

const app = pageScript();

// The source of one top-level function of the page script, from "function <name>(" (or "async function") to its
// closing brace. The body starts at the first ") {" because a parameter list can hold a "{" too.
function fn(name) {
  const m = new RegExp(`\\n(async )?function ${name}\\(`).exec(app);
  assert.ok(m, `function ${name} not found`);
  const start = m.index;
  let depth = 0;
  for (let i = app.indexOf(') {', start) + 2; i < app.length; i += 1) {
    if (app[i] === '{') depth += 1;
    if (app[i] === '}' && (depth -= 1) === 0) return app.slice(start, i + 1);
  }
  throw new Error(`function ${name} has no end`);
}

function drawer({ peek = null, selected = [], suggesting = [] } = {}) {
  const ctx = {
    peekId: peek,
    allMatching: false,
    selected: new Map(selected.map((id) => [id, []])),
    suggesting: new Set(suggesting),
    editing: {},
    peekRowEl: () => ({}),
    shownJob: () => null,
    document: { querySelector: () => ({}) },
  };
  vm.runInNewContext(`${fn('editTarget')}\nthis.editTarget = editTarget;`, ctx);
  return ctx.editTarget;
}

test('#105: the drawer offers no Edit for a bookmark whose suggestion is still running', () => {
  assert.equal(drawer({ selected: [7] })(), 7);
  assert.equal(drawer({ selected: [7], suggesting: [7] })(), null);
  assert.equal(drawer({ peek: 7 })(), 7);
  assert.equal(drawer({ peek: 7, suggesting: [7] })(), null);
});

test('#105: a single-row suggestion updates the drawer when it starts', () => {
  const body = fn('suggestAct');
  assert.ok(body.indexOf('renderSelection()') > body.indexOf('suggesting.add(id)'));
});

function jobPage() {
  const calls = [];
  const el = () => ({ textContent: '', focus() {} });
  const ctx = {
    calls,
    $: el,
    clearSelection: () => calls.push('clear'),
    renderProgress: () => {},
    renderSelection: () => {},
    pollJob: () => {},
  };
  vm.runInNewContext(`${fn('showJob')}\nthis.showJob = showJob;`, ctx);
  return ctx;
}

test('#106: an apply from the review keeps the rows that the user selected', () => {
  const page = jobPage();
  page.showJob('j1', { keepSelection: true });
  assert.deepEqual(page.calls, []);
  const body = fn('applyCards');
  assert.match(body, /showJob\(started\.id, \{keepSelection: true\}\)/);
});

test('#106: a list reload gives the selected rows their new tags', () => {
  const body = fn('run');
  const at = body.indexOf('lastResults = d.results;');
  assert.ok(at > 0);
  assert.ok(body.indexOf('selected.set(b.id, b.tags)') > at);
});

test('#106: a normal bulk job still clears the selection', () => {
  const page = jobPage();
  page.showJob('j2');
  assert.deepEqual(page.calls, ['clear']);
});
