// Pure rules of the browser. The tests run this file without a page.
// The checks match the server limits (config.js). The server still checks every save.
// The review rules (reviewStart and the functions after it) decide what a suggestion card shows and sends.

// The maximum length of a note. The server has the same limit (config.js, noteLength).
const NOTE_MAX = 10000;

// True when `tags` has `tag`. Letter case is ignored.
function hasTag(tags, tag) { return tags.some(t => t.toLowerCase() === tag.toLowerCase()); }

// Add `tag` to the end of `tags` when the list does not have it yet (letter case is ignored).
function addTag(tags, tag) { if (!hasTag(tags, tag)) tags.push(tag); }

// The problem with adding one tag to a bookmark that has these tags. Empty text means the tag can be added.
// A tag that is already in the list is not a problem. It is simply not added twice.
function tagProblem(tag, tags) {
  if (hasTag(tags, tag)) return '';
  if (tag.length > 50) return 'A tag can have at most 50 characters.';
  if (tag.includes(',')) return 'Tags cannot contain commas.';
  if (tags.length >= 20) return 'A bookmark can have at most 20 tags.';
  return '';
}

// Add the tags that `text` holds. A comma ends a tag. Each part is trimmed, and an empty part is skipped.
// Returns {rest, problem}. rest is the text that was not added, from the part that failed on. problem is the
// reason that stopped the adding, or ''. Parts before the failed one are added.
function addTyped(tags, text) {
  const parts = text.split(',').map(p => p.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const problem = tagProblem(parts[i], tags);
    if (problem) return {rest: parts.slice(i).join(', '), problem};
    addTag(tags, parts[i]);
  }
  return {rest: '', problem: ''};
}

// The options of the tag box of the editor. query: the text after the last comma. allTags: [{name, count}].
// An option is {kind, value, label, count}. A tag that the bookmark has is not offered. Tags that start with
// the query come first, then the most used. A query that is not a known tag adds one option to add it (no count).
function tagOptions(tags, query, allTags, limit = 12) {
  const q0 = query.trim(), q = q0.toLowerCase();
  const hits = allTags
    .filter(t => !hasTag(tags, t.name) && (!q || t.name.toLowerCase().includes(q)))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || b.count - a.count)
    .slice(0, limit)
    .map(t => ({kind: 'tag', value: t.name, label: t.name, count: t.count}));
  if (q0 && !allTags.some(t => t.name.toLowerCase() === q) && !hasTag(tags, q0)) hits.push({kind: 'tag', value: q0, label: `Add new tag: ${q0}`, isNew: true});
  return hits;
}

// The options of the folder box of the editor. query: the text of the box. folders: [{id, label, count}].
// An option is {kind, value, label, count}. A folder with the text (ignoring case) comes first. When no folder
// has the text, the last option creates a folder with that name (kind 'newfolder', no count).
function folderOptions(folders, query) {
  const q0 = query.trim(), q = q0.toLowerCase();
  const hits = folders
    .filter(f => !q || f.label.toLowerCase().includes(q))
    .sort((a, b) => Number(b.label.toLowerCase() === q) - Number(a.label.toLowerCase() === q))
    .map(f => ({kind: 'folder', value: String(f.id), label: f.label, count: f.count}));
  if (q0 && !folders.some(f => f.label.toLowerCase() === q)) hits.push({kind: 'newfolder', value: q0, label: `Create as a new folder: ${q0}`});
  return hits;
}

// ---- The review of a batch suggestion (docs/ui-elements.md, section 5.6) ----
// A bookmark that is in a folder keeps its folder unless the user selects a different one on its card.
// A bookmark in Unsorted (folder ID -1) starts with the folder of the model, as before.

// True when the bookmark of a suggestion row is in a folder.
function reviewSorted(s) { return s.current_folder_id !== -1; }

// The folder that a card starts with, and the folder that the model suggests in its place.
// folder: a folder ID as text, 'new' for the proposed folder, or '' for no folder.
// suggested: null, or {value, name, isNew}. value is a folder ID as text, or 'new'.
function reviewStart(s) {
  const f = s.folder;
  if (!reviewSorted(s)) return {folder: f.action === 'existing' ? String(f.folderId) : '', suggested: null};
  let suggested = null;
  if (f.action === 'existing' && f.folderId !== s.current_folder_id) suggested = {value: String(f.folderId), name: f.name, isNew: false};
  else if (f.action === 'propose') suggested = {value: 'new', name: f.name, isNew: true};
  return {folder: String(s.current_folder_id), suggested};
}

// True when the two tag lists have the same tags. Letter case and order are ignored.
function sameTags(a, b) {
  const low = list => [...new Set(list.map(t => t.toLowerCase()))].sort();
  const x = low(a), y = low(b);
  return x.length === y.length && x.every((t, i) => t === y[i]);
}

// True when the only suggestion of a card is a different folder, and the user did not decide yet.
// card: {s, folder, suggested, edited}. tags: the tags that Apply would save for the card.
// Such a card changes nothing as it is, so it waits for the user and is not in "Apply all".
function reviewWaits(card, tags) {
  return Boolean(card.suggested) && !card.edited && card.folder === String(card.s.current_folder_id)
    && sameTags(tags, card.s.current_tags);
}

// True when "Apply all" takes the card: it has a folder, it is ready or the user changed it, and it does not wait.
function reviewInApplyAll(card, tags) {
  return Boolean(card.folder) && (card.s.status === 'ready' || card.edited) && !reviewWaits(card, tags);
}

// What Apply sends for a card: {id, folderId, tags}, or {id, newFolder, tags} for a proposed folder.
// A proposed folder is sent only when the card has it selected ('new'), or when the card has no folder and
// the user pressed "Create folder and apply" (create). A card of a sorted bookmark starts with its current folder.
// It has no folder only after the user selects "Choose a folder" in Edit.
function reviewChange(card, tags, create) {
  const folder = card.folder || (create && card.s.folder.action === 'propose' ? 'new' : '');
  return folder === 'new' ? {id: card.s.id, newFolder: card.s.folder.name, tags} : {id: card.s.id, folderId: Number(folder), tags};
}

// ---- The suggestion for one bookmark, in the editor (docs/ui-elements.md, section 5.4) ----

// What the editor shows for the answer of /api/suggest. d: the answer. folderId: the folder that the editor has now.
// Returns {reason, warn, folder, proposed, left, profile}:
//  - reason: the reason of the model. warn: true when the model is not sure.
//  - folder: {id, label, selected} for a suggested folder that is not the folder of the bookmark, or null.
//  - proposed: the name of a new folder that the model proposed, or ''.
//  - left: the text for the suggested tags that are over the tag limit, or ''.
//  - profile: the tags from the profile of the user, as {tag, entryName}. The editor does not select them at first.
function suggestionNote(d, folderId) {
  const n = d.tagsLeftOut || 0, f = d.suggestedFolder;
  return {
    reason: d.reason || '',
    warn: d.status !== 'ready',
    folder: f ? {id: String(f.id), label: f.label, selected: String(folderId) === String(f.id)} : null,
    proposed: d.proposedFolder || '',
    profile: (d.profileTags || []).map(p => ({tag: p.tag, entryName: p.entryName})),
    left: n ? `${n} suggested ${n === 1 ? 'tag was' : 'tags were'} left out: a bookmark can have at most 20 tags.` : '',
  };
}

// ---- The selection and the bookmarks that are related by meaning (docs/ui-elements.md, section 4.3) ----
// A text search can show hits by meaning (`match` is 'meaning') between the direct hits. A bulk
// action on "all matching bookmarks" does not have them. So only the word matches are part of each selection
// that the user did not make row by row.
// The badge of a hit by meaning: how near the bookmark is to the search text. The score is the cosine
// similarity. With the model baai/bge-m3, the scores of real hits are between 0.45 and about 0.7, so a percent
// misleads: the level says more. The two limits come from a measurement with 868 bookmarks (2026-12-02).
function relatedLevel(score) { return score >= 0.58 ? 'Closely related' : score >= 0.5 ? 'Related' : 'Loosely related'; }
// A count of exact matches as text: "1 exact match", "23 exact matches".
function exactMatches(n) { return `${n} exact match${n === 1 ? '' : 'es'}`; }
// The direct hits of the page: the rows that are not hits by meaning.
function wordRows(results) { return results.filter(b => b.match !== 'meaning'); }
// True when a bookmark is part of the selection. With "all matching", each word match on each page is, and
// no related bookmark is. `related` has the IDs of the related bookmarks that the page showed.
function selectionHas(id, selected, allMatching, related) { return allMatching ? !related.has(id) : selected.has(id); }
// The rows of a Shift+click range, from position lo to hi. With "all matching", a related row is not in it.
function rangeRows(results, lo, hi, allMatching, related) {
  return results.slice(lo, hi + 1).filter(b => !(allMatching && related.has(b.id)));
}
// The count of the ticked bookmarks that are word matches. The page offers "Select all N matching bookmarks"
// while it is less than N, so a ticked related bookmark does not hide the offer.
function wordTicks(selected, related) { return [...selected.keys()].filter(id => !related.has(id)).length; }
// The step from "all matching" to a selection row by row, when the user removes the tick of one row: the
// word matches of the page stay selected, without that row.
function tickWordRows(selected, results, without) {
  for (const b of wordRows(results)) selected.set(b.id, b.tags);
  selected.delete(without);
}
