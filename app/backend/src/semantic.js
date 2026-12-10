// The semantic part of the search: it compares the search text with the stored embedding vectors of the
// bookmarks (src/embed-index.js keeps them). It sends the search text to the embeddings endpoint.
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { embed, EmbedStopped } from './embeddings.js';
import { failureOf, indexOn } from './embed-index.js';
import { generation, tokensLeaving } from './oauth.js';

// True when this process can search by meaning. The same condition as the index job.
export function semanticOn(svc) {
  return indexOn(svc);
}

// A vector with the length 1, so the dot product of two of them is their cosine. Null for a zero vector.
function unit(vector) {
  let sum = 0;
  for (const x of vector) sum += x * x;
  if (!(sum > 0)) return null;
  const length = Math.sqrt(sum);
  return Float32Array.from(vector, (x) => x / length);
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// The vector of a search text leaves the memory at its time limit, also when no search comes after it.
// The timer has only the names of the entry, never the vector or the list of the user: an entry that was
// removed before (the limit of 100, a disconnect, a data delete) is free at once.
function expireLater(svc, userId, key, at) {
  setTimeout(() => {
    const cache = svc.queryVectors?.get(userId);
    if (cache?.get(key)?.at === at) cache.delete(key);
    if (cache?.size === 0) svc.queryVectors.delete(userId);
  }, config.embed.queryCacheMs).unref();
}

// The vector of a search text. The last vectors of each user stay in memory for a short time, so a page change
// or a filter change with the same text makes no new request. The key is a hash: the search text itself does
// not stay in memory. A disconnect, a new connection and "Delete my data" drop the entries of the user
// (forget in src/library.js). The request has one try and a short timeout: the list must not wait long.
// `same` is true while the connection of the search is the connection of the user. The text is not sent
// after a change, and an answer that comes after a change is not kept.
async function queryVector(svc, userId, text, embedFn, same, now) {
  const caches = (svc.queryVectors ??= new Map());
  const key = createHash('sha256').update(`${config.embed.model}\n${text}`).digest('hex');
  const kept = caches.get(userId)?.get(key);
  if (kept && now() - kept.at < config.embed.queryCacheMs) return kept.vector;
  const [raw] = await embedFn([text], { tries: 1, timeoutMs: config.embed.queryTimeoutMs, keepGoing: same });
  const vector = unit(raw);
  if (!same()) return null;
  const cache = caches.get(userId) ?? new Map();
  caches.set(userId, cache);
  cache.delete(key);
  const entry = { at: now(), vector };
  cache.set(key, entry);
  if (cache.size > config.embed.queryCache) cache.delete(cache.keys().next().value);
  expireLater(svc, userId, key, entry.at);
  return vector;
}

// The stored vectors of one user, each with the length 1. They stay in memory for a short time, because a
// search can have many requests. They are for the connection generation `gen`. A disconnect, a new connection
// and a run of the index job that changed a vector drop them (forget in src/library.js).
async function userVectors(svc, userId, gen, same, now) {
  const cache = (svc.vectorCache ??= new Map());
  const kept = cache.get(userId);
  if (kept && kept.gen === gen && now() - kept.at < config.embed.vectorCacheMs) return kept.vectors;
  const vectors = new Map();
  for (const [id, vector] of await svc.store.embeddings(userId, config.embed.model)) {
    const made = unit(vector);
    if (made) vectors.set(id, made);
  }
  // A change of the connection during the read leaves nothing in memory.
  if (same()) cache.set(userId, { gen, at: now(), vectors });
  return vectors;
}

// How near each bookmark of the user is to the search text: a Map of bookmark ID to a score from -1 to 1.
// A bookmark with no stored vector is not in it. It returns null when the semantic search is off, when the
// text is empty, or when the endpoint or the database fails. The caller then searches by words only. The log
// of a failure has no search text.
// `c` is the object from loadAll with the bookmarks of the search. The scores are for the connection that
// loaded it and that still has its tokens, with the same checks as the index job (indexUser in src/embed-index.js): the generation, the
// change marker, the leave marker and the cache object. After a disconnect, a data delete or a new
// connection, the search text is not sent, and the result is null: the vectors can be those of another account.
export async function semanticScores(svc, userId, text, c, opts = {}) {
  const query = String(text ?? '').trim();
  if (!semanticOn(svc) || !query) return null;
  const gen = c.gen ?? generation(svc, userId);
  const same = () => generation(svc, userId) === gen && !svc.changing?.has(userId) && !tokensLeaving(svc, userId)
    && svc.cache.get(userId) === c;
  const now = opts.now ?? Date.now;
  try {
    // The tokens are read too: at the end of a disconnect, the leave marker goes away a moment before the
    // cache object does, and the generation of a fresh load is the new one. `same` is then true with no tokens.
    // After the read, the client asks `same` again, immediately before it sends the text.
    if (!same() || !(await svc.store.getTokens(userId))) return null;
    const q = await queryVector(svc, userId, query, opts.embed ?? svc.embed ?? embed, same, now);
    if (!q) return null;
    const scores = new Map();
    for (const [id, vector] of await userVectors(svc, userId, gen, same, now)) {
      if (vector.length === q.length) scores.set(id, dot(q, vector));
    }
    return same() ? scores : null;
  } catch (err) {
    if (err instanceof EmbedStopped) return null;
    console.error(`The semantic search of ${userId} failed: ${failureOf(err)}`);
    return null;
  }
}
