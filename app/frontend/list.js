// The page script: the bookmark list, the paging and the cards. dupes-view.js has the duplicate view, and editor.js has the row editor.
// index.html loads the parts of the page script in order (see its <script> tags). The parts share one global scope.

// ---- The list ----
// The video players that are open. The ids of the bookmarks. A new search, filter, page or page size closes them all,
// and so does a page load (docs/ui-elements.md, 5.2 6b). playingView is the list view that the open players belong to.
const playing = new Set();
let playingView = null;
// The logo of the player button of a YouTube video. It is decoration: the button has its name in aria-label.
const YT_ICON = '<svg class="yt-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31 31 0 0 0 0 12a31 31 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 24 12a31 31 0 0 0-.5-5.8zM9.6 15.6V8.4L15.8 12z"/></svg>';
// A play triangle for the other services.
const PLAY_ICON = '<svg class="play-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';

// The button of the player, and the frame when the player is open. Nothing loads from the video service before the click.
// The frame address comes from the server (b.player, video.js). Its tooltip and its name are "Play video", or "Hide video".
function playerHtml(b) {
  const open = playing.has(b.id);
  const label = open ? 'Hide video' : 'Play video';
  const icon = b.player.service === 'youtube' ? YT_ICON : PLAY_ICON;
  const button = `<button class="btn sm icon-btn" data-play="${b.id}" aria-expanded="${open}" aria-controls="player-${b.id}" aria-label="${label}" title="${label}">${icon}</button>`;
  const frame = open
    ? `<div class="player" id="player-${b.id}"><iframe src="${esc(b.player.src)}" title="Video: ${esc(b.title)}" referrerpolicy="strict-origin-when-cross-origin" allow="encrypted-media; picture-in-picture; web-share" allowfullscreen></iframe></div>`
    : '';
  return `<div class="player-row">${button}</div>${frame}`;
}

$('list').addEventListener('click', e => {
  const btn = e.target.closest('[data-play]');
  if (!btn) return;
  const id = Number(btn.dataset.play);
  if (playing.has(id)) playing.delete(id); else playing.add(id);
  render();
  // The redraw replaces the button. The focus goes back to the new button of the same card.
  document.querySelector(`[data-play="${id}"]`)?.focus();
});
// The filters of the list that the page shows now, as text. Null before the first list.
let listFilter = null;
function filterParams() {
  const p = new URLSearchParams({q: $('q').value, tags: $('tags').value, collection: folder,
                                 sort: $('sort').value, visited: $('visited').value, status: $('statusFilter').value, preset});
  if (preset === 'custom') { p.set('from', $('from').value); p.set('to', $('to').value); }
  if ($('statusFilter').value === 'needs' && needsKind) p.set('needs', needsKind);
  p.set('tz', TZ);
  return p;
}

// background: a live reload while a job runs (liveReload). It draws nothing if the user works in the list now.
async function run({background = false} = {}) {
  const err = dateError();
  $('dateErr').textContent = err;
  if (err) { $('count').textContent = 'Fix the dates to see results.'; return; }
  const seq = ++runSeq;
  const p = filterParams();
  // The filter words of this request. A later change of the filters cannot mix new words with an old count.
  const where = filterSummary();
  // The label of the sort of this request, for the count line.
  const sortLabel = $('sort').selectedOptions[0]?.textContent ?? '';
  const asked = p.toString(); // the filters of this request, without the page
  p.set('page', String(page)); p.set('pageSize', String(pageSize));
  // A background reload of the same view keeps the open players. Any other view closes them (docs/ui-elements.md, 5.2 6b).
  const view = `${asked}|${page}|${pageSize}`;
  if (view !== playingView) { playing.clear(); playingView = view; }
  let d;
  try {
    d = await api('/api/bookmarks?' + p);
  } catch (err) {
    if (seq === runSeq) $('count').textContent = 'Error: ' + err.message;
    return;
  }
  if (seq !== runSeq) return; // a newer search has started, so this answer is out of date
  // The focus can move into the list while the request waits. Then the background answer is dropped.
  if (background && listBusy()) { liveAt = 0; return; }
  loaded = true;
  // The related bookmarks are those of the filters of the list, with or without a selection. New filters start again.
  if (asked !== listFilter) relatedIds.clear();
  listFilter = asked;
  // The hits by meaning are cards as the others, so the user can edit and select them. They are not in
  // d.matched, and "Select all N matching bookmarks" does not have them.
  lastResults = d.results;
  // A selection can stay over a job (an apply from the review). The "Remove tags" panel counts the tags of
  // the selection, so the selected rows of this page take their new tags.
  d.results.forEach(b => { if (selected.has(b.id)) selected.set(b.id, b.tags); });
  d.results.forEach(b => b.match === 'meaning' ? relatedIds.add(b.id) : relatedIds.delete(b.id));
  lastGroups = d.groups ?? null;
  // first is the position of the first row on this page. Row numbers count from it.
  pageInfo = {matched: d.matched, direct: d.direct ?? d.matched, total: d.total, pages: d.pages, first: (d.page - 1) * d.pageSize};
  page = d.page;
  const from = (d.page - 1) * d.pageSize + 1, to = from + d.results.length - 1;
  if (d.total === 0) $('count').textContent = 'No bookmarks yet.';
  else {
    const tail = where ? ` ${where}` : '';
    if (lastGroups) {
      const n = kind => lastGroups.filter(g => g.section === kind).length;
      $('count').textContent = `${plural(n('definite'), 'duplicate group')} and ${plural(n('possible'), 'possible group')}${tail}`;
    } else if (d.matched === 0) $('count').textContent = `No bookmarks match${tail}.`;
    else if (activeFilterCount() === 0 && d.pages === 1) $('count').textContent = `${plural(d.matched, 'bookmark')}`;
    else $('count').textContent = `Showing ${from}–${to} of ${plural(d.matched, 'bookmark')}${tail}`;
  }
  // The search by meaning: how many of the bookmarks have the words, and how many are hits by meaning.
  if (d.semantic === 'on' && d.matched > d.direct) $('count').textContent += ` (${exactMatches(d.direct)}, ${d.matched - d.direct} related)`;
  // The order of the list. The duplicate view has its own order, and an empty list has none.
  if (d.matched > 0 && !lastGroups && sortLabel) $('count').textContent += ` - sorted by ${sortLabel}`;
  if (d.semantic === 'failed') $('count').textContent += `${d.matched > 0 ? '.' : ''} The search for related bookmarks is not available now. The list shows the exact matches only.`;
  filteredPresets = d.presets ?? null;
  needsCounts = d.needsCounts ?? null;
  renderPresetCounts();
  renderNeedsSwitch();
  renderPaging();
  render();
}

function renderPaging() {
  document.querySelectorAll('[data-paging]').forEach(nav => {
    if (!loaded || pageInfo.matched === 0) { nav.innerHTML = ''; return; }
    nav.innerHTML = `<button class="btn sm" data-page="prev" ${page <= 1 ? 'disabled' : ''}>Previous</button>
      <span class="page">Page ${page} of ${pageInfo.pages}</span>
      <button class="btn sm" data-page="next" ${page >= pageInfo.pages ? 'disabled' : ''}>Next</button>
      <label class="lbl">Page size <select data-pagesize aria-label="Page size">${[25, 50, 100].map(n => `<option value="${n}" ${n === pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
  });
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-page]');
  if (b) goPage(b.dataset.page === 'next' ? 1 : -1);
});
// Moves one page on. The list starts again at the top of the page.
function goPage(step) {
  page += step;
  return run().then(() => { $('appMain').scrollTo({top: 0}); window.scrollTo({top: 0}); });
}
document.addEventListener('change', e => {
  if (!e.target.matches('[data-pagesize]')) return;
  pageSize = Number(e.target.value);
  page = 1;
  run();
});

function render() {
  if (!loaded) return;
  if (inReview()) renderReview(); // the row numbers on the cards follow the page
  $('list').innerHTML = lastGroups ? dupesHtml() : lastResults.map((b, i) => card(b, pageInfo.first + i + 1)).join('') ||
    `<li class="empty">${pageInfo.total === 0 ? 'No bookmarks yet.' : 'No bookmarks match.'}</li>`;
  renderSelection();
}

// n is the row number in the whole result, not only on this page.
function card(b, n) {
  const ed = editing[b.id];
  const sel = selected.has(b.id);
  // A text search shows all dates. Each result then shows the date preset that it belongs to.
  const period = $('q').value.trim() ? {today: 'Today', last7: 'Last 7 days', last30: 'Last 30 days', older: 'Older than 30 days'}[b.period] : '';
  // With the search by meaning: how the bookmark matches the search text. A direct hit has the search words.
  // A hit by meaning does not have them: its badge shows how near it is to the search text (relatedLevel), in
  // three steps of colour. The tooltip has the similarity in percent.
  const how = b.match === 'meaning'
    ? `<span class="badge meaning ${relatedLevel(b.score ?? 0).split(' ')[0].toLowerCase()}" title="This bookmark does not have the search words. Its text is near the search text in meaning. Similarity: ${Math.round((b.score ?? 0) * 100)}%.">${relatedLevel(b.score ?? 0)}</span>`
    : b.match === 'words' ? '<span class="badge direct" title="This bookmark has the search words.">Exact match</span>' : '';
  const badges = how + (b.is_new ? '<span class="badge new">New</span>' : '') +
                 (b.needs && !b.is_new ? '<span class="badge needs">No folder or tags</span>' : '') +
                 (b.dupes ? `<span class="badge dupe">Same URL as ${plural(b.dupes, 'other')}</span>`
                  : b.maybe_dupes ? `<span class="badge maybe">Possibly same URL as ${plural(b.maybe_dupes, 'other')}</span>` : '');
  const visit = b.visits ? `visited ${b.visits}× (last ${esc(localDateTime(b.last_visit))})` : 'not visited';
  const webLink = /^https?:\/\//.test(b.link);
  const title = webLink
    ? `<a class="title" href="/go/${b.id}" target="_blank" rel="noopener" aria-label="${esc(b.title)}, opens in a new tab" title="${esc(b.title)}">${esc(b.title)}</a>`
    : `<span class="title" title="${esc(b.title)}">${esc(b.title)}</span><span class="warn-text">This link cannot be opened.</span>`;
  const tags = ed ? ed.tags : b.tags;
  const chips = tags.map(t => `<button type="button" class="chip" data-tag="${esc(t)}" aria-pressed="false">${esc(t)}</button>`).join('');
  let action = '';
  if (ed) action = editorHtml(b, ed);
  else {
    // Every card can be edited. Cards that are new or have no folder or tags can also get a suggestion.
    // A redrawn card keeps the disabled state of a pending suggestion. Otherwise a click could start a second one.
    const pending = suggesting.has(b.id);
    const suggest = b.is_new || b.needs
      ? `<button class="btn sm" data-act="suggest" data-id="${b.id}" ${pending ? 'disabled' : ''} title="Sends the title, link, note, excerpt, current folder and tags of this bookmark, your folder names, your known tags and the active entries of My context to the language model, through OpenRouter">${pending ? 'Asking the model...' : 'Suggest folder and tags'}</button>`
      : '';
    action = `<div class="actions"><button class="btn sm" data-act="edit" data-id="${b.id}" ${pending ? 'disabled' : ''}>Edit</button>${suggest}</div>`;
  }
  return `
    <li class="row${sel ? ' selected' : ''}" data-id="${b.id}">
      <input class="chk" type="checkbox" data-sel="${b.id}" ${sel ? 'checked' : ''} aria-label="Select ${esc(b.title)}">
      <span class="tile" style="--h:${hue(b.collection_id)}" aria-hidden="true">${esc((b.domain || '?')[0].toUpperCase())}</span>
      <div class="body">
        <div class="title-line"><span class="rownum">${n}</span>${aiMarkHtml(aiMark(b.id))}${title}${badges}</div>
        <div class="meta">${[esc(b.domain), esc(b.collection), `<span class="d">${esc(localDateTime(b.created))}</span> (${ago(b.created)})`, period, visit].filter(Boolean).map(x => `<span>${x}</span>`).join('')}</div>
        ${dupeHtml(b)}
        ${b.excerpt ? `<div class="excerpt">${esc(b.excerpt)}</div>` : ''}
        ${b.note ? `<div class="note"><span class="lbl">Note</span>${esc(b.note)}</div>` : ''}
        ${b.player ? playerHtml(b) : ''}
      </div>
      <div class="chips">${chips}</div>
      ${action}
    </li>`;
}
