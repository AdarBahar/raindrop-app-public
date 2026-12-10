// The index job of the semantic search: it keeps one embedding vector for each bookmark of a user
// (migration 006). It sends the text of the bookmarks to the embeddings endpoint (src/embeddings.js).
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { embed, EmbedError, embedEnabled, EmbedStopped } from './embeddings.js';
import { loadAll } from './library.js';
import { generation, tokensLeaving } from './oauth.js';
import { outsideTurns, serialize } from './util.js';

// True when this process keeps the index: the service turns it on (src/index.js) and the endpoint is set.
// A test service does not turn it on, so a token in the env file never causes a request from a test.
export function indexOn(svc) {
  return Boolean(svc.indexEmbeddings) && embedEnabled();
}

// The text of one bookmark that goes to the model: the title, the excerpt, the note, the tags, the folder
// name and the domain, one on each line. The link is not in it: its words are mostly noise.
// A bookmark with no folder has no folder line.
export function embedText(item, collections) {
  const folderId = item.collection?.$id;
  const folder = folderId === -1 ? '' : collections.get(folderId) ?? '';
  return [item.title, item.excerpt, item.note, (item.tags ?? []).join(', '), folder, item.domain]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

const hashOf = (text) => createHash('sha256').update(text).digest('hex');

// Bring the stored vectors of one user up to date with the bookmarks in `c` (the object from loadAll).
//  - A bookmark with no vector, with a vector of another model, or with a changed text gets a new vector.
//  - The vector of a bookmark that is gone, or that has no text, is deleted.
// The texts are read at the start, so a later change of a bookmark waits for the next run.
// The model calls run outside the queue. Each database write takes a short queue turn and checks that the
// connection is the same, so a disconnect during a run leaves no vector behind. Never call this inside a
// queue turn of the same user.
// The run is for the connection that loaded `c`: its generation is `c.gen` (src/library.js). If the generation
// of the user is different now, the bookmarks belong to an old connection, and the run stops at once. This
// also covers the time in a disconnect, a data delete or a revoke when the generation is new already and the
// tokens and the cache still exist. A `c` with no `gen` (not from loadAll) uses opts.gen, the generation that
// the caller read before it got `c`.
// It returns { embedded, deleted, stopped }. stopped is true when the connection changed during the run.
// An error from the endpoint or the database ends the run. The vectors that were saved before it stay.
export async function indexUser(svc, userId, c, opts = {}) {
  const embedFn = opts.embed ?? embed;
  const model = config.embed.model;
  const gen = c.gen ?? opts.gen ?? generation(svc, userId);
  const result = { embedded: 0, deleted: 0, stopped: false };

  const current = new Map();
  for (const item of c.items) {
    const text = embedText(item, c.collections);
    if (text) current.set(item._id, { id: item._id, text, hash: hashOf(text) });
  }
  const stored = await svc.store.embeddingKeys(userId);
  const todo = [...current.values()].filter((e) => {
    const key = stored.get(e.id);
    return !key || key.model !== model || key.hash !== e.hash;
  });
  const gone = [...stored.keys()].filter((id) => !current.has(id));

  // True while the bookmarks in `c` belong to the connection of the user. Four things show a change:
  //  - The generation: each connect, disconnect and data delete changes it, before the tokens change.
  //  - The change marker (beginConnectionChange): during a new connection, the generation is new already,
  //    but the cache can still have the bookmarks of the old account.
  //  - The cache object: forget() drops it at each disconnect, new connection and revoke. A job that has the
  //    old object has the old bookmarks.
  //  - The leave marker (tokensLeaving): a disconnect, a data delete or a revoke deletes the tokens now. A
  //    load that started after the generation changed has the new generation and the bookmarks of the
  //    connection that goes away. When the marker is gone, the tokens are gone, and connected() is false.
  const same = () => generation(svc, userId) === gen && !svc.changing?.has(userId) && !tokensLeaving(svc, userId)
    && svc.cache.get(userId) === c;
  // True while the user has the connection that the run started with.
  const connected = async () => same() && Boolean(await svc.store.getTokens(userId));
  // One write in a queue turn. It returns false, and writes nothing, when the connection changed.
  const write = (fn) => serialize(userId, async () => {
    if (!(await connected())) return false;
    await fn();
    return true;
  });
  const stop = () => {
    result.stopped = true;
    return result;
  };

  if (gone.length) {
    if (!(await write(() => svc.store.deleteEmbeddings(userId, gone)))) return stop();
    result.deleted = gone.length;
  }
  for (let i = 0; i < todo.length; i += config.embed.batch) {
    // No text goes to the endpoint after a disconnect or a revoke. The client asks again before each try
    // of a request, so a disconnect during the pause of a retry also stops it.
    if (!(await connected())) return stop();
    const part = todo.slice(i, i + config.embed.batch);
    let vectors;
    try {
      vectors = await embedFn(part.map((e) => e.text), { keepGoing: same });
    } catch (err) {
      if (err instanceof EmbedStopped) return stop();
      throw err;
    }
    const entries = part.map((e, at) => ({ id: e.id, hash: e.hash, vector: vectors[at] }));
    if (!(await write(() => svc.store.saveEmbeddings(userId, model, entries)))) return stop();
    result.embedded += part.length;
  }
  return result;
}

// What the log says about a failed run. An endpoint can repeat its input in an error text, and the input is
// the text of bookmarks. So the log has the kind of the error and its status or code, never its message.
export function failureOf(err) {
  if (err instanceof EmbedError) return `the embeddings endpoint answered with an error (status ${err.status})`;
  return `${err?.name ?? 'Error'}${err?.code ? ` (code ${err.code})` : ''}`;
}

// Start a run of the index job for one user in the background, if none runs and the last one is not too
// recent. It returns at once and never throws. The job starts outside every queue turn of the caller.
// Without the index (indexOn), it does nothing.
export function scheduleIndex(svc, userId, opts = {}) {
  if (!indexOn(svc)) return null;
  const states = (svc.indexing ??= new Map());
  const state = states.get(userId) ?? { running: null, next: 0 };
  states.set(userId, state);
  const now = opts.now ?? Date.now;
  if (state.running || now() < state.next) return state.running;
  // No run starts while the user connects a Raindrop account: the cache can have the bookmarks of the old one.
  // The same for a user whose tokens are in the process of removal.
  if (svc.changing?.has(userId) || tokensLeaving(svc, userId)) return null;

  state.running = outsideTurns(async () => {
    try {
      // For a cache with no generation of its own. It is read before the load, which can end after a disconnect.
      const gen = generation(svc, userId);
      const result = await indexUser(svc, userId, await loadAll(svc, userId), { ...opts, gen });
      state.next = now() + config.embed.indexIntervalMs;
      if (result.embedded || result.deleted) {
        svc.vectorCache?.delete(userId); // the search reads the new vectors (src/semantic.js)
        console.log(`embeddings user=${userId} embedded=${result.embedded} deleted=${result.deleted}${result.stopped ? ' stopped=1' : ''}`);
      }
      return result;
    } catch (err) {
      console.error(`The embeddings index of ${userId} failed: ${failureOf(err)}`);
      state.next = now() + config.embed.indexRetryMs;
      return null;
    } finally {
      state.running = null;
    }
  });
  return state.running;
}
