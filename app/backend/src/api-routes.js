// The API routes (/api/...) and the link route (/go/...).
import { config } from './config.js';
import * as bookmarks from './bookmarks.js';
import * as bulk from './bulk.js';
import * as profile from './profile.js';
import { RequestError, serialize } from './util.js';
import { noteText, tagList } from './limits.js';
import { currentUser } from './identity.js';
import { disconnect } from './oauth.js';
import { cancelSync, ensureSnapshot, syncNow } from './sync.js';
import { indexOn, scheduleIndex } from './embed-index.js';
import { readJson, sendJson } from './http.js';

export async function goLink(path, req, res, svc) {
  const userId = currentUser(req);
  if (!userId) return sendJson(res, 401, { error: 'Sign in first.' });
  // The stored copy is made before the turn, never inside it (docs/bookmark-store-plan.md, section 3).
  if (await svc.store.getTokens(userId)) await ensureSnapshot(svc, userId);
  // Counts a visit, so it takes the user's queue: a visit cannot be written after delete-my-data.
  const link = await serialize(userId, () => bookmarks.go(svc, userId, path.slice('/go/'.length)));
  if (!link) return sendJson(res, 404, { error: 'bookmark not found' });
  res.writeHead(302, { Location: link });
  res.end();
}

export async function api(method, path, url, req, res, svc) {
  const userId = currentUser(req);
  if (method === 'GET' && path === '/api/me') {
    // logoutUrl is null when no sign-out address is configured. version is the release id.
    const meta = { logoutUrl: config.adminLogoutUrl || null, version: config.version, lastChecked: null };
    if (!userId) return sendJson(res, 200, { user: null, connected: false, raindrop: null, ...meta });
    await svc.store.ensureUser(userId);
    let raindrop = null;
    if (await svc.store.getTokens(userId)) {
      try {
        raindrop = await bookmarks.account(svc, userId);
      } catch {
        raindrop = null; // an expired connection is removed by the check, so it is not reported
      }
    }
    // Read the status after the check. The check can remove an expired connection.
    const connected = Boolean(await svc.store.getTokens(userId));
    if (!connected) raindrop = null;
    // If the migration has not run yet, the column is missing. /api/me still answers, with null.
    const lastChecked = await svc.store.lastChecked(userId).catch(() => null);
    // With the stored copy: when the last full sync ended, and the error of the last try, if it failed.
    const sync = config.bookmarkStore && connected ? await svc.store.getSyncState(userId).catch(() => null) : null;
    // The two fields exist only with the stored copy, so the answer is the same as before when it is off.
    const syncFields = config.bookmarkStore ? { syncedAt: sync?.lastFullAt ?? null, syncError: sync?.lastError ?? null } : {};
    return sendJson(res, 200, { user: userId, connected, raindrop, ...meta, lastChecked, ...syncFields });
  }
  if (!userId) return sendJson(res, 401, { error: 'Sign in first.' });

  if (method === 'POST' && path === '/api/disconnect') {
    // disconnect() changes the connection generation first. A sync or a write that started before it
    // then finds the change and writes nothing. The rows go in a queue turn, after the writes in progress.
    await disconnect(svc, userId);
    forgetUserState(svc, userId);
    // Without the stored copy, the embedding vectors are the only rows that this deletes.
    if (config.bookmarkStore || indexOn(svc)) await serialize(userId, () => svc.store.deleteBookmarkStore(userId));
    return sendJson(res, 200, { ok: true });
  }
  // Removes everything the app keeps about this user: the connection, the visits, the New and known
  // lists, the change log with bookmark titles, and the profile. The bookmarks themselves stay in Raindrop.
  // It takes the user's queue. Every write of the user's rows (job steps, saves, visits, checks) is in that
  // queue, so each one either finished before this starts or runs after it and finds nothing to write to.
  if (method === 'POST' && path === '/api/delete-data') {
    await serialize(userId, async () => {
      await disconnect(svc, userId);
      forgetUserState(svc, userId);
      await svc.store.deleteUserData(userId);
    });
    return sendJson(res, 200, { ok: true });
  }
  // The profile holds no Raindrop data, so its routes work without a Raindrop connection (docs/profile-plan.md).
  if (method === 'GET' && path === '/api/profile') return sendJson(res, 200, await profile.view(svc, userId));
  if (method === 'POST' && path === '/api/profile/entry') {
    const input = await readJson(req);
    const entry = profile.parseEntry(input);
    // A new or changed tag is compared with the Raindrop tags. They are read here, before the queue turn,
    // because the read can start the first sync. The turn checks again that the entry did not change.
    let tags;
    if (entry.tag) {
      const stored = entry.id ? (await svc.store.profile(userId)).find((e) => e.id === entry.id) : null;
      if (profile.setsNewTag(entry, stored)) tags = await profile.raindropTags(svc, userId);
    }
    const saved = await serialize(userId, () => profile.save(svc, userId, entry, { tags, reuseTag: input?.reuseTag === true }));
    return sendJson(res, saved.tagExists ? 409 : 200, saved);
  }
  if (method === 'POST' && path === '/api/profile/entry/delete') {
    const id = profile.entryId((await readJson(req))?.id);
    return sendJson(res, 200, await serialize(userId, () => profile.remove(svc, userId, id)));
  }
  if (!(await svc.store.getTokens(userId))) {
    return sendJson(res, 409, { error: 'Connect Raindrop first.', connect: true });
  }

  // With the stored copy, the first request of a user makes the copy. It runs here, before any queue turn.
  // The progress route must not wait: the loading bar polls it while the first sync runs.
  // A sync request has its own step. Job status and cancel read the jobs in memory.
  const needsCopy = !(method === 'GET' && path === '/api/progress')
    && !(method === 'POST' && path === '/api/pull')
    && !path.startsWith('/api/bulk/');
  if (needsCopy) await ensureSnapshot(svc, userId);

  if (method === 'GET' && path === '/api/meta') {
    return sendJson(res, 200, await bookmarks.meta(svc, userId, url.searchParams.get('tz') ?? ''));
  }
  if (method === 'GET' && path === '/api/bookmarks') {
    const found = await bookmarks.search(svc, userId, Object.fromEntries(url.searchParams));
    // The list is the page that each visit loads, so the index job starts here. It runs in the background.
    scheduleIndex(svc, userId);
    return sendJson(res, 200, found);
  }
  if (method === 'GET' && path === '/api/progress') return sendJson(res, 200, bookmarks.progress(svc, userId));
  // The quick check reads only. It takes no queue turn.
  if (method === 'GET' && path === '/api/changes') return sendJson(res, 200, await bookmarks.changes(svc, userId));
  if (method === 'POST' && path === '/api/pull') {
    // With the stored copy, the full sync runs first, outside the queue. The check then reads the new copy
    // inside its turn. Without the copy, pull loads from Raindrop inside the turn, as before.
    if (config.bookmarkStore) await syncNow(svc, userId);
    // The check writes the user's rows, so it takes the user's queue (see delete-my-data).
    const result = await serialize(userId, async () => {
      const found = await bookmarks.pull(svc, userId);
      bookmarks.forgetChanges(svc, userId); // the next quick check compares with the new bookmarks
      // Written only after the check succeeds. A failed check keeps the earlier time.
      // A failed save of the time must not fail a check that worked. The check is still done.
      await svc.store.setLastChecked(userId, new Date().toISOString()).catch((err) => {
        console.error('Could not save the last check time:', err.message);
      });
      return found;
    });
    return sendJson(res, 200, result);
  }

  const body = method === 'POST' ? await readJson(req) : {};
  if (method === 'POST' && path === '/api/suggest') {
    return sendJson(res, 200, await bookmarks.suggest(svc, userId, Number(body.id)));
  }
  if (method === 'POST' && path === '/api/save') {
    // Saves share the queue with bulk jobs, so they cannot overwrite each other's tags.
    const saved = await serialize(userId, () => bookmarks.save(svc, userId, Number(body.id), Number(body.folderId), tagList(body.tags), noteText(body.note)));
    return sendJson(res, 200, saved);
  }
  if (method === 'POST' && path === '/api/folder') {
    // A turn of the user's queue, so the database write of the new folder cannot come after a disconnect.
    return sendJson(res, 200, await serialize(userId, () => bookmarks.createFolder(svc, userId, body.name ?? '')));
  }
  if (method === 'POST' && (path === '/api/duplicates/keep' || path === '/api/duplicates/unkeep')) {
    // "Keep all" on a duplicate group, and its Undo. A turn of the user's queue, like the other writes of the user's rows.
    const keep = path === '/api/duplicates/keep';
    return sendJson(res, 200, await serialize(userId, () => bookmarks.keepDuplicates(svc, userId, body.section, body.key, keep)));
  }
  if (method === 'POST' && path === '/api/bulk') {
    if (body.action === 'apply' && body.from === undefined) throw new RequestError(400, 'Apply needs the review it came from.');
    return sendJson(res, 200, bulk.jobView(await bulk.startJob(svc, userId, body)));
  }
  const job = path.match(/^\/api\/bulk\/([0-9a-f-]{36})(\/cancel|\/undo)?$/);
  if (job && method === 'GET' && !job[2]) {
    const found = bulk.getJob(svc, userId, job[1]);
    return found ? sendJson(res, 200, bulk.jobView(found)) : sendJson(res, 404, { error: 'job not found' });
  }
  if (job && method === 'POST' && job[2] === '/cancel') {
    const found = bulk.cancelJob(svc, userId, job[1]);
    return found ? sendJson(res, 200, bulk.jobView(found)) : sendJson(res, 404, { error: 'job not found' });
  }
  if (job && method === 'POST' && job[2] === '/undo') {
    return sendJson(res, 200, bulk.jobView(await bulk.startUndo(svc, userId, job[1])));
  }
  return sendJson(res, 404, { error: 'not found' });
}

// Forget the state in memory of a user: the cache, the bulk jobs and the sync timer. Keep this order.
export function forgetUserState(svc, userId) {
  bookmarks.forget(svc, userId);
  bulk.forgetJobs(svc, userId);
  cancelSync(svc, userId);
}
