// The page script: the duplicate view of the list. See list.js.
// index.html loads the parts of the page script in order (see its <script> tags). The parts share one global scope.

// The duplicate view: the section "Duplicates", then "Possible duplicates". Each group has a header with its
// reason and two actions. In a group, the newest bookmark comes first. An empty section says so.
// A bookmark can be in a definite group and in a possible group. It shows one time, in the first group, so
// the rows are in the order of lastResults (Shift+click uses that order). The header of a later group says
// how many of its bookmarks are in a group above.
function dupesHtml() {
  const byId = new Map(lastResults.map(b => [b.id, b]));
  const shown = new Set();
  let n = 0;
  const section = (kind, title) => {
    const groups = lastGroups.map((g, i) => [g, i]).filter(([g]) => g.section === kind);
    const head = `<li class="dupe-section"><h2>${title}</h2></li>`;
    if (!groups.length) return head + '<li class="empty">No duplicates found.</li>';
    return head + groups.map(([g, i]) => {
      const why = kind === 'definite' ? `The same ${g.note || 'page'}.` : `Possibly the same page: ${g.why}.`;
      const fresh = g.ids.filter(id => !shown.has(id));
      const above = g.ids.length - fresh.length;
      fresh.forEach(id => shown.add(id));
      const where = above ? ` ${above === g.ids.length ? 'All' : above} of them ${above === 1 ? 'is' : 'are'} in a group above.` : '';
      // "Keep recent" would also move bookmarks that show only in a group above. The user must see each row
      // that an action moves, so the button is off. After the group above is done, this group is new again.
      const recent = above
        ? `<button class="btn sm" disabled aria-describedby="dupeAbove${i}">Keep recent</button><span class="dupe-hint" id="dupeAbove${i}">Do the group above first.</span>`
        : `<button class="btn sm" data-keep-recent="${i}" title="Keep the newest bookmark and move the others to the folder ${ARCHIVE}">Keep recent</button>`;
      return `<li class="dupe-group"><span>${plural(g.ids.length, 'bookmark')}.${where} ${esc(why)}</span>
          ${recent}
          <button class="btn sm" data-keep-all="${i}" title="Keep all the bookmarks of this group and hide the group">Keep all</button></li>` +
        fresh.map(id => card(byId.get(id), ++n)).join('');
    }).join('');
  };
  return section('definite', 'Duplicates') + section('possible', 'Possible duplicates');
}

// In the duplicate view, the card shows the full link, so the user can compare the links of a group.
function dupeHtml(b) {
  return lastGroups ? `<div class="dupe-link">${esc(b.link)}</div>` : '';
}

// "Keep recent": select the older bookmarks of the group and open the Archive step. The user confirms there.
// The move is a bulk job, so its progress and Undo are the same as for the bulk Archive.
function keepRecent(g) {
  const byId = new Map(lastResults.map(b => [b.id, b]));
  clearSelection();
  for (const id of g.ids.slice(1)) selected.set(id, byId.get(id)?.tags ?? []);
  renderSelection();
  bulkPanel('archive');
  $('bulkGo')?.focus();
}

// "Keep all": the server stores the group, and the group does not show again. Undo shows it again.
async function keepAll(g, keep = true) {
  try {
    await postJson(keep ? '/api/duplicates/keep' : '/api/duplicates/unkeep', {section: g.section, key: g.key});
  } catch (err) {
    if (keep) {
      $('status').textContent = 'Error: Keep all failed: ' + err.message;
      render(); // draws the list again from the last answer, so the "Keep all" button works again
      focusKeepAll(g);
    } else {
      // The Undo link stays, so the user can try again.
      $('status').innerHTML = `${esc('Error: Undo failed: ' + err.message)} <button type="button" class="status-link" id="unkeepGroup">Undo</button>`;
      $('unkeepGroup').focus();
    }
    return;
  }
  keptGroup = keep ? g : null;
  $('status').innerHTML = keep
    ? `${esc('Group kept. It shows again only when a new bookmark joins the group.')} <button type="button" class="status-link" id="unkeepGroup">Undo</button>`
    : esc('The group shows again.');
  await run();
  // The redraw removes the button that had the focus. Keep the focus near the action.
  if (keep) $('unkeepGroup')?.focus();
  else focusKeepAll(g);
}
// The "Keep all" button of a group, or the first control of the list when the group is not there.
function focusKeepAll(g) {
  const i = (lastGroups ?? []).findIndex(x => x.section === g.section && x.key === g.key);
  (document.querySelector(`[data-keep-all="${i}"]`) ?? $('selectAll')).focus();
}

document.addEventListener('click', e => {
  const recent = e.target.closest('[data-keep-recent]');
  if (recent && lastGroups) keepRecent(lastGroups[Number(recent.dataset.keepRecent)]);
  const all = e.target.closest('[data-keep-all]');
  if (all && lastGroups) { all.disabled = true; keepAll(lastGroups[Number(all.dataset.keepAll)]); }
  if (e.target.id === 'unkeepGroup' && keptGroup) keepAll(keptGroup, false);
});
