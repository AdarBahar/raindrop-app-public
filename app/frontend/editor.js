// The page script: the row editor of a bookmark (folder, tags, note, suggestion, save). See list.js.
// index.html loads the parts of the page script in order (see its <script> tags). The parts share one global scope.

// Move focus into the editor of one bookmark, to its folder select.
function focusEditor(id) {
  // The folder box is open only after "Change folder". Otherwise the button has the focus.
  (document.querySelector(`[data-act="folder"][data-id="${id}"]`) ?? document.querySelector(`[data-act="change-folder"][data-id="${id}"]`))?.focus();
}

// Move focus back to the bookmark after its editor closes: the Edit button of that card.
function returnFocus(id) {
  const target = document.querySelector(`[data-act="edit"][data-id="${id}"]`) ?? document.querySelector(`a[href="/go/${id}"]`);
  target?.focus();
}

// The note of a bookmark as a text box holds it: each line end is "\n".
const noteOf = item => (item?.note ?? '').replace(/\r\n?/g, '\n');

// The note fields of a new editor. `text` is the text of the note box. `noteBase` is the note when the editor
// opened. A list refresh can change the note of the bookmark while the editor is open, so the editor
// compares its text with `noteBase`, not with the bookmark.
const noteStart = item => ({text: noteOf(item), noteBase: noteOf(item)});

// True when the editor holds the same folder and tags as the saved bookmark, and the note that it started with.
function unchanged(id) {
  const item = lastResults.find(x => x.id === id);
  const ed = editing[id];
  return Boolean(item) && !ed.creating && String(ed.folderId) === String(item.collection_id) &&
         ed.tags.length === item.tags.length && ed.tags.every((t, i) => t === item.tags[i]) && ed.text === ed.noteBase;
}

// The suggestion of the model in the editor: its reason, and a folder that the user can select.
// A bookmark that is in a folder keeps it unless the user selects the suggested folder. Nothing is created here.
function noteHtml(b, ed) {
  const n = suggestionNote(ed.note, ed.folderId), off = ed.busy ? 'disabled' : '';
  const folder = !n.folder ? ''
    : n.folder.selected ? `<div class="muted">Suggested folder: ${esc(n.folder.label)} (selected).</div>`
    : `<div>Suggested folder: ${esc(n.folder.label)} <button class="btn sm" data-act="usefolder" data-id="${b.id}" ${off}>Move to this folder</button></div>`;
  // The button opens the "New folder name" box with the proposed name. "Create folder" creates it.
  const made = metaFolders.some(f => f.label === n.proposed);
  const proposed = !n.proposed ? ''
    : `<div>The model proposed a new folder: ${esc(n.proposed)}. ${made || ed.creating ? '' : `<button class="btn sm" data-act="useproposed" data-id="${b.id}" ${off}>Use this name</button>`}</div>`;
  // A tag from the profile has a box that is not checked at first. A checked box adds the tag to the tags of the editor.
  const has = tag => hasTag(ed.tags, tag);
  const profile = n.profile.map((p, k) => `<label class="ed-ptag"><input type="checkbox" id="ptag-${b.id}-${k}" data-act="ptag" data-id="${b.id}" value="${esc(p.tag)}"${has(p.tag) ? ' checked' : ''} ${off}> Add tag: ${esc(p.tag)} <span class="muted">(from your profile: ${esc(p.entryName)})</span></label>`).join('');
  return `<div class="ed-note">
        ${n.reason ? `<div class="${n.warn ? 'warn-text' : 'muted'}">Suggestion: ${esc(n.reason)}</div>` : ''}
        ${folder}${proposed}
        ${n.left ? `<div class="muted">${esc(n.left)}</div>` : ''}
        ${profile}
      </div>`;
}

// The name of a folder by its ID, or '' when the folder is not in the list.
const folderLabel = id => metaFolders.find(f => String(f.id) === String(id))?.label ?? '';

// The text of the folder box. While the user types, the box holds what the user typed (folderQuery).
// Otherwise it holds the name of the chosen folder. When the new folder row is open without typed text, the box is empty.
// When the user chose "Create as a new folder", the box keeps the typed text, and the new folder row has the same text.
const folderShown = ed => ed.folderQuery ?? (ed.creating ? '' : folderLabel(ed.folderId));

// The options that a box offers now. kind: 'folder' or 'tag'. The folder box offers every folder until the user types.
// The tag box offers the tags that match the text after the last comma.
function comboItems(id, kind) {
  const ed = editing[id];
  if (kind === 'folder') return folderOptions(metaFolders, ed.folderQuery ?? '');
  return tagOptions(ed.tags, (ed.draft ?? '').split(',').pop(), metaTags);
}

// True when the list of a box shows: the box is open, and it has options.
const comboOpen = (id, kind) => editing[id].open === kind && comboItems(id, kind).length > 0;

// The list of one box. Its options have no line between them. A count shows after the name on the same line.
function comboListHtml(id, kind) {
  const ed = editing[id], items = comboItems(id, kind), open = comboOpen(id, kind);
  const rows = items.map((o, k) => {
    const on = k === ed.active;
    const count = o.count !== undefined ? ` <span class="muted">(${o.count})</span>` : '';
    return `<li role="option" id="${kind}-opt-${id}-${k}" class="combo-opt${on ? ' on' : ''}" aria-selected="${on}" data-act="pick" data-id="${id}" data-kind="${o.kind}" data-value="${esc(o.value)}">${esc(o.label)}${count}</li>`;
  }).join('');
  return `<ul id="${kind}opts-${id}" class="combo-list" role="listbox" aria-label="${kind === 'folder' ? 'Folders' : 'Tags'}"${open ? '' : ' hidden'}>${rows}</ul>`;
}

// One input with its list. The input is a combo box: it names its list and the active option.
function comboInput(id, kind, value, extra) {
  const ed = editing[id], open = comboOpen(id, kind);
  const active = open && (ed.active ?? -1) >= 0 ? ` aria-activedescendant="${kind}-opt-${id}-${ed.active}"` : '';
  const input = kind === 'folder'
    ? `<input id="folder-${id}" data-act="folder" data-id="${id}" role="combobox" aria-autocomplete="list" aria-controls="folderopts-${id}" aria-expanded="${open}"${active} autocomplete="off" value="${esc(value)}" ${extra}>`
    : `<input id="newtag-${id}" data-act="newtag" data-id="${id}" role="combobox" aria-autocomplete="list" aria-controls="tagopts-${id}" aria-expanded="${open}"${active} aria-describedby="taghint-${id}" aria-label="Add tag" autocomplete="off" value="${esc(value)}" ${extra}>`;
  return `<div class="combo">${input}${comboListHtml(id, kind)}</div>`;
}

// Redraw the list of one box, and the ARIA state of its input. The input itself is not redrawn, so it keeps the focus.
// The loop refreshes every input that has this bookmark ID. Each input finds its own list next to it, and does not
// use the IDs. The duplicates view shows each bookmark once, so the loop normally handles one input only.
function refreshCombo(id, kind) {
  const ed = editing[id];
  if (!ed) return;
  if ((ed.active ?? -1) >= comboItems(id, kind).length) ed.active = -1;
  const open = comboOpen(id, kind);
  document.querySelectorAll(`[data-act="${kind === 'folder' ? 'folder' : 'newtag'}"][data-id="${id}"]`).forEach(input => {
    const ul = input.parentElement?.querySelector('.combo-list');
    if (ul) ul.outerHTML = comboListHtml(id, kind);
    input.setAttribute('aria-expanded', String(open));
    if (open && ed.active >= 0) input.setAttribute('aria-activedescendant', `${kind}-opt-${id}-${ed.active}`);
    else input.removeAttribute('aria-activedescendant');
  });
}

// Open the list of a box at once, for example after a click. Nothing is chosen.
function openCombo(id, kind) {
  const ed = editing[id];
  if (!ed) return;
  ed.open = kind; ed.active = -1;
  refreshCombo(id, kind);
}

// Move the active option of a box down (step 1) or up (step -1). A closed box opens first.
function moveActive(id, kind, step) {
  const ed = editing[id], n = comboItems(id, kind).length;
  if (!n) return;
  if (ed.open !== kind) { ed.open = kind; ed.active = -1; }
  const a = ed.active ?? -1;
  ed.active = a < 0 ? (step > 0 ? 0 : n - 1) : (a + step + n) % n;
  refreshCombo(id, kind);
  document.getElementById(`${kind}-opt-${id}-${ed.active}`)?.scrollIntoView({block: 'nearest'});
}

// Use one option of a box. A folder is chosen. A new folder name opens the new folder row. A tag is added.
// The list closes after the choice. Nothing is saved until Save.
// fromTab: the choice came from a Tab press. A tag that fails the rules then moves the focus to Save.
function useOption(id, o, fromTab = false) {
  const ed = editing[id];
  ed.open = null; ed.active = -1; ed.error = '';
  if (o.kind === 'folder') {
    ed.folderId = o.value; ed.folderQuery = null; ed.creating = false; ed.newName = ''; ed.editFolder = false;
    render();
    focusEditor(id);
  } else if (o.kind === 'newfolder') {
    ed.creating = true; ed.newName = o.value; ed.folderQuery = o.value;
    render();
    document.querySelector(`[data-act="newfolder-name"][data-id="${id}"]`)?.focus();
  } else {
    // Only the last part of the draft becomes the chosen tag. The parts before it stay, and they are checked too.
    // A part that fails stays in the box with its error.
    const parts = (ed.draft ?? '').split(',');
    parts[parts.length - 1] = o.value;
    const r = addTyped(ed.tags, parts.join(','));
    ed.draft = r.rest;
    ed.error = r.problem ? 'Error: ' + r.problem : '';
    render();
    if (fromTab && r.problem) document.querySelector(`[data-act="save"][data-id="${id}"]`)?.focus();
    else document.querySelector(`[data-act="newtag"][data-id="${id}"]`)?.focus();
  }
}

function editorHtml(b, ed) {
  // The folder row. It shows the folder as text, with "Change folder". The folder box opens with that button,
  // or while a new folder is named. "Cancel" closes the box and keeps the folder.
  const folderPart = ed.editFolder || ed.creating
    ? `<div class="field"><label for="folder-${b.id}">Folder</label>
        <div class="line">${comboInput(b.id, 'folder', folderShown(ed), `placeholder="Type a folder name"`)}
        <button class="btn sm" data-act="folder-cancel" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Cancel</button></div>
        <span class="field-hint">Pick a folder from the list. Cancel keeps the current folder.</span></div>`
    : `<div class="field"><span class="lbl">Folder</span>
        <div class="line"><span class="folder-now">${esc(folderLabel(ed.folderId) || '(none)')}</span>
        <button class="btn sm" data-act="change-folder" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Change folder</button></div></div>`;
  const newBox = ed.creating ? `
      <div class="field"><label for="newfolder-${b.id}">New folder name</label>
        <div class="line">
          <input id="newfolder-${b.id}" data-act="newfolder-name" data-id="${b.id}" placeholder="New folder name" value="${esc(ed.newName || '')}" maxlength="100">
          <button class="btn sm" data-act="newfolder-ok" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Create folder</button>
          <button class="btn sm" data-act="newfolder-cancel" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Cancel</button>
        </div></div>` : '';
  const chips = ed.tags.map(t => `<span class="chip">${esc(t)}<button type="button" class="x" data-act="rmtag" data-id="${b.id}" data-tag="${esc(t)}" aria-label="Remove tag ${esc(t)}">×</button></span>`).join('');
  const confirm = ed.confirmDiscard ? `
      <div class="confirm">Discard the changes to this bookmark?
        <button class="btn sm" data-act="discard-yes" data-id="${b.id}">Discard</button>
        <button class="btn sm" data-act="discard-no" data-id="${b.id}">Keep editing</button>
      </div>` : '';
  return `
    <div class="editor" role="group" aria-label="Edit ${esc(b.title)}">
      ${ed.note ? noteHtml(b, ed) : ''}
      <div class="line">
        ${folderPart}
        ${newBox}
      </div>
      <div class="field"><label for="note-${b.id}">Note</label><textarea id="note-${b.id}" data-act="notetext" data-id="${b.id}" rows="3" maxlength="${NOTE_MAX}" dir="auto" placeholder="Your note for this bookmark">
${esc(ed.text ?? '')}</textarea></div>
      <div class="tags-row"><span class="lbl">Tags</span>${chips || '<span class="none">none</span>'}</div>
      <div class="line">
        <div class="field"><label for="newtag-${b.id}">Add tag</label>${comboInput(b.id, 'tag', ed.draft || '', `placeholder="Add tag, press Enter"`)}
          <span class="field-hint" id="taghint-${b.id}">Tab picks an existing tag only. Enter adds the typed text as a tag, also a new one.</span></div>
      </div>
      <span class="err" role="alert">${esc(ed.error || '')}</span>
      <span class="warn-text">${esc(ed.warn || '')}</span>
      <div class="ed-actions">
        <button class="btn sm primary" data-act="save" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Save</button>
        <button class="btn sm" data-act="discard" data-id="${b.id}" ${ed.busy ? 'disabled' : ''}>Discard</button>
        <button class="btn sm" data-act="archive" data-id="${b.id}" ${ed.busy ? 'disabled' : ''} title="Save the tags and move this bookmark to the folder ${ARCHIVE}">Archive</button>
      </div>
      ${confirm}
    </div>`;
}

// Update one card in place after a save, so the list does not jump.
function applySaved(id, d) {
  const item = lastResults.find(x => x.id === id);
  if (item) { item.is_new = false; item.needs = false; item.tags = d.tags; item.collection = d.label; item.collection_id = d.folderId; item.note = d.note; }
  if (selected.has(id)) selected.set(id, d.tags);
}

// The start state of the editor: the bookmark's current folder, tags and note.
const editorStart = item => ({folderId: String(item.collection_id), tags: [...item.tags], ...noteStart(item)});

// The actions of the editor buttons (data-act). Each one gets the button, the bookmark id and the action.
async function suggestAct(btn, id) {
  // One suggestion at a time for each bookmark. A second click would start a second request.
  if (suggesting.has(id)) return;
  // While the model answers, Edit is off. Otherwise the answer would replace what the user edits.
  suggesting.add(id);
  btn.disabled = true; btn.textContent = 'Asking the model...';
  const edit = document.querySelector(`[data-act="edit"][data-id="${id}"]`);
  if (edit) edit.disabled = true;
  renderAiMarks();
  renderSelection(); // the drawer hides its Edit until the suggestion ends (render() shows it again)
  // The status line is a live region. Its text is announced while the model answers.
  const statusBefore = $('status').textContent;
  $('status').textContent = 'Asking the model...';
  try {
    const d = await postJson('/api/suggest', {id});
    // note: the answer of the model. The editor shows its reason and its folder suggestion.
    editing[id] = {folderId: String(d.folderId), tags: d.tags, note: d, ...noteStart(lastResults.find(x => x.id === id))};
  } catch (err) {
    const item = lastResults.find(x => x.id === id);
    editing[id] = {...editorStart(item), error: 'Error: Suggestion failed: ' + err.message};
  }
  suggesting.delete(id);
  $('status').textContent = statusBefore;
  render();
  focusEditor(id);
}

function editAct(btn, id) {
  // Edit is ignored while a suggestion is pending. See suggestAct.
  if (suggesting.has(id)) return;
  // The editor starts with the bookmark's current folder, tags and note. Nothing is saved until Save.
  editing[id] = editorStart(lastResults.find(x => x.id === id));
  render();
  focusEditor(id);
}

function useFolderAct(btn, id) {
  const ed = editing[id];
  ed.folderId = String(ed.note.suggestedFolder.id); ed.creating = false; ed.editFolder = false; ed.folderQuery = null; ed.error = '';
  render();
  focusEditor(id);
}

function useProposedAct(btn, id) {
  // Only the name box opens. The folder is created when the user selects "Create folder".
  const ed = editing[id];
  ed.creating = true; ed.newName = ed.note.proposedFolder; ed.error = '';
  render();
  document.querySelector(`[data-act="newfolder-name"][data-id="${id}"]`)?.focus();
}

function removeTagAct(btn, id) {
  const ed = editing[id];
  ed.tags = ed.tags.filter(t => t !== btn.dataset.tag);
  ed.error = '';
  render();
  document.querySelector(`[data-act="newtag"][data-id="${id}"]`)?.focus();
}

function newFolderCancelAct(btn, id) {
  const ed = editing[id];
  ed.creating = false; ed.newName = ''; ed.folderQuery = null; ed.error = '';
  render();
  focusEditor(id);
}

async function newFolderOkAct(btn, id) {
  const ed = editing[id];
  ed.busy = true; ed.error = ''; render();
  try {
    const created = await createFolder((ed.newName || '').trim());
    ed.folderId = String(created.id);
    ed.creating = false; ed.editFolder = false; ed.newName = ''; ed.folderQuery = null; ed.busy = false;
    await refreshMeta();
    render();
    focusEditor(id);
  } catch (err) {
    ed.busy = false; ed.error = 'Error: Create folder failed: ' + err.message; render();
    document.querySelector(`[data-act="newfolder-name"][data-id="${id}"]`)?.focus();
  }
}

function discardAct(btn, id) {
  // With changes, a confirm step first. Without changes, the editor closes at once.
  if (unchanged(id)) { delete editing[id]; render(); returnFocus(id); }
  else { editing[id].confirmDiscard = true; render(); document.querySelector(`[data-act="discard-yes"][data-id="${id}"]`)?.focus(); }
}

function discardYesAct(btn, id) {
  delete editing[id];
  render();
  returnFocus(id);
}

function discardNoAct(btn, id) {
  editing[id].confirmDiscard = false;
  render();
  focusEditor(id);
}

// Save, and Archive: a save with the folder Archive.
async function saveAct(btn, id, act) {
  const ed = editing[id];
  if (act === 'save' && ed.creating) { ed.error = 'Error: Create the folder first, or choose an existing folder.'; render(); return; }
  // A tag typed but not confirmed with Enter is added now, so Save keeps it. Commas separate tags.
  // A tag that fails the check stays in the draft, so the user can correct it.
  const typed = (ed.draft ?? '').trim();
  if (typed) {
    const r = addTyped(ed.tags, typed);
    if (r.problem) { ed.busy = false; ed.draft = r.rest; ed.error = 'Error: ' + r.problem; render(); return; }
    ed.draft = '';
  }
  ed.busy = true; ed.error = ''; ed.warn = ''; render();
  // Archive is a save with the folder "Archive". The editor keeps its own folder choice, so a failed
  // Archive does not make a later Save move the bookmark to Archive.
  let folderId = ed.folderId;
  if (act === 'archive') {
    try {
      folderId = (await ensureArchive()).id;
    } catch (err) {
      ed.busy = false; ed.error = `Error: Create folder ${ARCHIVE} failed: ` + err.message; render();
      focusEditor(id);
      return;
    }
  }
  try {
    // The note goes to the server only when the user changed it. Without it, the server keeps the note.
    const body = {id, folderId: Number(folderId), tags: ed.tags};
    if (ed.text !== ed.noteBase) body.note = ed.text;
    const d = await postJson('/api/save', body);
    delete editing[id];
    applySaved(id, d);
    const done = act === 'archive' ? `Moved to ${ARCHIVE}.` : 'Saved.';
    $('status').textContent = d.tags_match ? done : done + ' Raindrop stored different tags than you chose. Review the tags on this bookmark.';
    refreshMeta().then(refreshFilteredCounts).catch(reportError);
    render();
    returnFocus(id);
  } catch (err) {
    ed.busy = false; ed.error = 'Error: Save failed: ' + err.message; render();
    focusEditor(id);
  }
}

// A click on an option of a box. The option carries its kind and its value.
function pickAct(btn, id) {
  useOption(id, {kind: btn.dataset.kind, value: btn.dataset.value});
}

// Open the folder box after "Change folder". The text is selected, so the first typed letter replaces the name,
// and the list of folders opens.
function changeFolderAct(btn, id) {
  const ed = editing[id];
  ed.editFolder = true; ed.folderQuery = null; ed.error = '';
  render();
  const input = document.querySelector(`[data-act="folder"][data-id="${id}"]`);
  if (input) { input.focus(); input.select(); }
  openCombo(id, 'folder');
}

// Close the folder box and keep the chosen folder. Nothing changes. A new folder row is closed too.
function folderCancelAct(btn, id) {
  const ed = editing[id];
  ed.editFolder = false; ed.creating = false; ed.newName = ''; ed.folderQuery = null;
  ed.open = null; ed.active = -1; ed.error = '';
  render();
  focusEditor(id);
}

const EDITOR_ACTS = new Map([
  ['suggest', suggestAct],
  ['pick', pickAct],
  ['edit', editAct],
  ['usefolder', useFolderAct],
  ['useproposed', useProposedAct],
  ['rmtag', removeTagAct],
  ['newfolder-cancel', newFolderCancelAct],
  ['change-folder', changeFolderAct],
  ['folder-cancel', folderCancelAct],
  ['newfolder-ok', newFolderOkAct],
  ['discard', discardAct],
  ['discard-yes', discardYesAct],
  ['discard-no', discardNoAct],
  ['save', saveAct],
  ['archive', saveAct],
]);

$('list').addEventListener('click', async e => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const act = btn.dataset.act;
  // The folder box and the tag box open their list on a click. The note box has no click action.
  const action = EDITOR_ACTS.get(act);
  if (action) await action(btn, id, act);
  else if (act === 'folder') {
    // The text of the folder box is selected, so the first typed letter replaces the folder name.
    btn.select();
    openCombo(id, 'folder');
  }
  else if (act === 'newtag') openCombo(id, 'tag');
});

// A press on an option keeps the focus in its box. Without this, the box would close before the click.
$('list').addEventListener('mousedown', e => {
  if (e.target.closest('[data-act="pick"]')) e.preventDefault();
});

$('list').addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.act === 'ptag') {
    // The box of a profile tag adds the tag to the editor or removes it. The tag rules of the editor apply.
    const ed = editing[Number(el.dataset.id)], tag = el.value;
    const problem = el.checked ? tagProblem(tag, ed.tags) : '';
    ed.error = problem ? 'Error: ' + problem : '';
    if (el.checked && !problem) addTag(ed.tags, tag);
    if (!el.checked) ed.tags = ed.tags.filter(t => t.toLowerCase() !== tag.toLowerCase());
    render();
    document.getElementById(el.id)?.focus();
    return;
  }
});

// Leaving a box closes its list. A folder box that the user typed in goes back to the chosen folder,
// unless the new folder row is open. Its text then belongs to the row.
// A box that is removed by a redraw is not connected, and it does nothing.
$('list').addEventListener('focusout', e => {
  const el = e.target, act = el.dataset.act;
  if ((act !== 'folder' && act !== 'newtag') || !el.isConnected) return;
  const id = Number(el.dataset.id), ed = editing[id];
  if (!ed) return;
  const kind = act === 'folder' ? 'folder' : 'tag';
  if (ed.open === kind) { ed.open = null; ed.active = -1; refreshCombo(id, kind); }
  if (kind === 'folder' && ed.folderQuery != null && !ed.creating) { ed.folderQuery = null; el.value = folderShown(ed); }
});

$('list').addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.act === 'newfolder-name') editing[Number(el.dataset.id)].newName = el.value;
  if (el.dataset.act === 'notetext') editing[Number(el.dataset.id)].text = el.value;
  // Typing opens the list of the box and fills it again. The draft and the folder text are kept in the editor
  // state, so a redraw does not lose them.
  if (el.dataset.act === 'folder') {
    const id = Number(el.dataset.id), ed = editing[id];
    ed.folderQuery = el.value; ed.open = 'folder'; ed.active = -1;
    refreshCombo(id, 'folder');
  }
  if (el.dataset.act === 'newtag') {
    const id = Number(el.dataset.id), ed = editing[id], cut = el.value.lastIndexOf(',');
    // During a composition the comma waits for the committed text. Then the next input event handles it.
    if (cut < 0 || e.isComposing) {
      ed.draft = el.value; ed.open = 'tag'; ed.active = -1;
      refreshCombo(id, 'tag');
      return;
    }
    // A comma ends the tag before it. That tag is added now. The text after the comma stays in the box.
    const r = addTyped(ed.tags, el.value.slice(0, cut)), tail = el.value.slice(cut + 1);
    ed.draft = r.rest ? [r.rest, tail].filter(Boolean).join(', ') : tail;
    ed.error = r.problem ? 'Error: ' + r.problem : '';
    ed.open = 'tag'; ed.active = -1;
    render();
    document.querySelector(`[data-act="newtag"][data-id="${id}"]`)?.focus();
  }
});

$('list').addEventListener('keydown', e => {
  // While an input method composes text, its keys belong to the composition. The boxes do not act on them.
  if (e.isComposing) return;
  const el = e.target, act = el.dataset.act;
  // The folder box and the tag box. Arrow keys move through the list. Enter uses the active option.
  // Escape closes an open list only, so the editor stays open.
  if ((act === 'folder' || act === 'newtag') && editing[Number(el.dataset.id)]) {
    const id = Number(el.dataset.id), ed = editing[id], kind = act === 'folder' ? 'folder' : 'tag';
    const active = ed.active ?? -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveActive(id, kind, e.key === 'ArrowDown' ? 1 : -1); return; }
    if (e.key === 'Escape' && ed.open === kind) { e.preventDefault(); ed.open = null; ed.active = -1; refreshCombo(id, kind); return; }
    // Escape with typed text in the folder box cancels the text. The chosen folder stays, and the editor stays open.
    if (e.key === 'Escape' && kind === 'folder' && ed.folderQuery != null && !ed.creating) {
      e.preventDefault();
      ed.folderQuery = null; ed.open = null; ed.active = -1;
      el.value = folderShown(ed);
      refreshCombo(id, kind);
      return;
    }
    // Escape with nothing typed closes the folder box, and keeps the folder. The editor stays open.
    if (e.key === 'Escape' && kind === 'folder' && ed.editFolder && !ed.creating) {
      e.preventDefault();
      folderCancelAct(null, id);
      return;
    }
    // With an open list, Enter takes the active option. Without one, it takes only a folder whose name is
    // the typed text, ignoring letter case. A partial match is not taken, so a focused box keeps its folder.
    if (e.key === 'Enter' && kind === 'folder' && ed.open === 'folder') {
      e.preventDefault();
      const items = comboItems(id, 'folder');
      const typed = (ed.folderQuery ?? '').trim().toLowerCase();
      const o = active >= 0 ? items[active] : items.find(x => x.kind === 'folder' && x.label.toLowerCase() === typed);
      if (o) useOption(id, o);
      return;
    }
    // Tab picks an existing tag only. It picks the active option. Without an active option, and with typed text,
    // it picks the first option of the list, which is the best match. A new tag is never picked by Tab. Without
    // such a choice, Tab moves on as usual, and a typed text stays in the box.
    if (kind === 'tag' && e.key === 'Tab' && !e.shiftKey && ed.open === 'tag') {
      const items = comboItems(id, 'tag');
      const typed = (ed.draft ?? '').split(',').pop().trim();
      const pick = active >= 0 ? items[active] : typed ? items[0] : undefined;
      if (pick && !pick.isNew) { e.preventDefault(); useOption(id, pick, true); return; }
    }
    // Enter adds the active option, or the typed text. A typed text can make a new tag. Commas separate tags.
    if (kind === 'tag' && e.key === 'Enter') {
      e.preventDefault();
      const o = ed.open === 'tag' && active >= 0 ? comboItems(id, 'tag')[active] : undefined;
      if (o) { useOption(id, o); return; }
      const r = addTyped(ed.tags, el.value);
      ed.draft = r.rest; ed.error = r.problem ? 'Error: ' + r.problem : ''; ed.open = null; ed.active = -1;
      render();
      const again = document.querySelector(`[data-act="newtag"][data-id="${id}"]`);
      if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      return;
    }
  }
  // Escape closes an editor that has no changes. Inside the new folder row, it closes that row only.
  if (e.key === 'Escape' && el.dataset.id && editing[Number(el.dataset.id)]) {
    const id = Number(el.dataset.id);
    // A save or a folder creation is running. Its result must reach this editor, so Escape waits.
    if (editing[id].busy) return;
    if (el.dataset.act === 'newfolder-name') {
      // The same reset as the Cancel button. The folder box then shows the chosen folder again.
      editing[id].creating = false; editing[id].newName = ''; editing[id].folderQuery = null;
      render();
      focusEditor(id);
    } else if (unchanged(id)) {
      delete editing[id];
      render();
      returnFocus(id);
    }
    return;
  }
  if (e.key === 'Enter' && el.dataset.act === 'newfolder-name') {
    e.preventDefault();
    document.querySelector(`[data-act="newfolder-ok"][data-id="${el.dataset.id}"]`).click();
  }
});
