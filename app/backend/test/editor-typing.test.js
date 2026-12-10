// The typing rules of the editor: the comma, the tag options and the folder options (docs/ui-elements.md, section 5.5).
// The rules are in frontend/rules.js and run here as code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { pageScript } from './helpers/frontend.js';

const source = readFileSync(new URL('../../frontend/rules.js', import.meta.url), 'utf8');
const sandbox = {};
// The sandbox has its own objects. A copy in this realm lets deepEqual compare them.
const plain = v => JSON.parse(JSON.stringify(v));
vm.runInNewContext(`${source}\nObject.assign(this, { addTyped, tagOptions, folderOptions });`, sandbox);
const addTyped = (...a) => plain(sandbox.addTyped(...a));
const tagOptions = (...a) => plain(sandbox.tagOptions(...a));
const folderOptions = (...a) => plain(sandbox.folderOptions(...a));

const allTags = [
  { name: 'code', count: 38 },
  { name: 'codex', count: 4 },
  { name: 'design', count: 32 },
  { name: 'mac', count: 99 },
];
const folders = [
  { id: 1, label: 'Mac & Apple', count: 12 },
  { id: 2, label: 'Code', count: 5 },
  { id: 3, label: 'Misc', count: 1 },
];

test('a comma ends a tag: each part is added, and empty parts are skipped', () => {
  const tags = ['mac'];
  assert.deepEqual(addTyped(tags, ' display , ,Old_Devices,'), { rest: '', problem: '' });
  assert.deepEqual(tags, ['mac', 'display', 'Old_Devices']);
});

test('a tag that the bookmark has is not added again, ignoring letter case', () => {
  const tags = ['Mac'];
  assert.deepEqual(addTyped(tags, 'mac, code'), { rest: '', problem: '' });
  assert.deepEqual(tags, ['Mac', 'code']);
});

test('the parts after a failed part stay in the box; the parts before it are added', () => {
  const tags = [];
  const tooLong = 'x'.repeat(51);
  const r = addTyped(tags, `ok, ${tooLong}, later`);
  assert.equal(r.problem, 'A tag can have at most 50 characters.');
  assert.equal(r.rest, `${tooLong}, later`);
  assert.deepEqual(tags, ['ok']);
});

test('the limit of 20 tags stops the adding', () => {
  const tags = Array.from({ length: 20 }, (_, i) => `t${i}`);
  const r = addTyped(tags, 'extra');
  assert.equal(r.problem, 'A bookmark can have at most 20 tags.');
  assert.equal(r.rest, 'extra');
  assert.equal(tags.length, 20);
});

test('the tag options match the text, show the most used first, and skip the tags of the bookmark', () => {
  const opts = tagOptions(['mac'], 'co', allTags);
  assert.deepEqual(opts.map(o => o.value), ['code', 'codex', 'co']);
  assert.deepEqual(opts[0], { kind: 'tag', value: 'code', label: 'code', count: 38 });
});

test('with an empty text, the tag options are the most used tags that the bookmark does not have', () => {
  assert.deepEqual(tagOptions(['mac'], '', allTags).map(o => o.value), ['code', 'design', 'codex']);
});

test('a text that is not a known tag adds one option to add it, with no count', () => {
  const opts = tagOptions([], 'newtag', allTags);
  assert.deepEqual(opts, [{ kind: 'tag', value: 'newtag', label: 'Add new tag: newtag', isNew: true }]);
});

test('a known tag does not get an add option, and a tag that the bookmark has is not offered', () => {
  assert.equal(tagOptions([], 'Code', allTags).some(o => o.kind === 'tag' && !o.count), false);
  assert.equal(tagOptions(['code'], 'code', allTags).some(o => o.value === 'code'), false);
});

test('the folder options match the text, ignoring letter case, and the folder with the same name comes first', () => {
  const opts = folderOptions(folders, 'co');
  assert.deepEqual(opts.map(o => o.value), ['2', 'co']);
  assert.deepEqual(opts[0], { kind: 'folder', value: '2', label: 'Code', count: 5 });
});

test('no folder has the text: the only option creates a folder with that name', () => {
  assert.deepEqual(folderOptions(folders, ' Projects '), [
    { kind: 'newfolder', value: 'Projects', label: 'Create as a new folder: Projects' },
  ]);
});

test('an empty text offers every folder and no option creates one', () => {
  assert.deepEqual(folderOptions(folders, '').map(o => o.value), ['1', '2', '3']);
});

test('the page script uses the typing rules in the folder box and the tag box', () => {
  const script = pageScript();
  assert.match(script, /id="folder-\$\{id\}" data-act="folder"/);
  assert.match(script, /id="newtag-\$\{id\}" data-act="newtag"/);
  assert.match(script, /class="combo-opt/);
  assert.doesNotMatch(script, /list="taglist"[^>]*data-act="newtag"|data-act="newtag"[^>]*list="taglist"/);
  assert.match(script, /const folderShown = ed => ed\.folderQuery \?\? \(ed\.creating \? '' : folderLabel\(ed\.folderId\)\);/);
  assert.match(script, /function refreshCombo\(id, kind\)/);
  assert.match(script, /if \(e\.key === 'Enter' && kind === 'folder' && ed\.open === 'folder'\)/);
  // Escape in the new folder row resets the folder box, as Cancel does.
  assert.match(script, /editing\[id\]\.creating = false; editing\[id\]\.newName = ''; editing\[id\]\.folderQuery = null;/);
  // A tag choice replaces only the last part of the draft, and the earlier parts are checked.
  assert.match(script, /parts\[parts\.length - 1\] = o\.value;\n\s+const r = addTyped\(ed\.tags, parts\.join\(','\)\);/);
  // A click selects the folder text, so the first typed letter replaces it.
  assert.match(script, /btn\.select\(\);\n\s+openCombo\(id, 'folder'\);/);
  // Escape with typed folder text cancels the text, and the chosen folder stays.
  assert.match(script, /ed\.folderQuery = null; ed\.open = null; ed\.active = -1;\n\s+el\.value = folderShown\(ed\);/);
  // Tab applies a typed tag, as Enter does. Without one, Tab moves on.
  assert.match(script, /pick && !pick\.isNew/);
  // Without an active option, Tab picks the first option when the user typed a tag.
  assert.match(script, /const typed = \(ed\.draft \?\? ''\)\.split\(','\)\.pop\(\)\.trim\(\);/);
  assert.match(script, /const pick = active >= 0 \? items\[active\] : typed \? items\[0\] : undefined;/);
  // A Tab on a tag option that fails the rules moves the focus to Save.
  assert.match(script, /if \(fromTab && r\.problem\) document\.querySelector\(`\[data-act="save"\]/);
  assert.match(script, /useOption\(id, pick, true\)/);
  // Save, Discard and Archive are in one footer, after the tags and the messages.
  assert.match(script, /<div class="ed-actions">\n\s+<button class="btn sm primary" data-act="save"/);
});


test('the folder row shows the folder with "Change folder"; Cancel closes the box; Tab picks an existing tag only', () => {
  const script = pageScript();
  assert.match(script, /data-act="change-folder" data-id/);
  assert.match(script, /data-act="folder-cancel" data-id/);
  assert.match(script, /function changeFolderAct\(btn, id\)/);
  assert.match(script, /input\.focus\(\); input\.select\(\);/);
  assert.match(script, /if \(fromTab && r\.problem\)/);
  assert.match(script, /Tab picks an existing tag only/);
});

test('the discard confirm step is a warning box below the footer buttons', () => {
  const script = pageScript();
  assert.match(script, /<\/div>\n\s+\$\{confirm\}/);
  const css = readFileSync(new URL('../../frontend/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.editor \.confirm \{[^}]*border: 1px solid var\(--warn\)/);
});
