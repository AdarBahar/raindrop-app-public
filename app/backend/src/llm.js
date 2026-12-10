import { config } from './config.js';
import { checkTagFormat } from './limits.js';
import { isTimeout, releaseBody, sleep, takeTurn } from './util.js';
import { addHebrewTag } from './rules.js';
import { buildMessagesV2, maxTokensV2 } from './llm-prompt.js';

// The tests and the evaluation script import these from llm.js.
export { buildMessagesV2, maxTokensV2 };

// A reply that cannot be read. classifyV2() retries only on this error.
export class ReplyError extends Error {}

// The pause before the next try of a failed request. It grows with each try. The tests set it to zero.
function retryWait(attempt) {
  return (config.llm.retryWaitMs ?? 2000) * (attempt + 1);
}

// Send one chat request to the OpenAI-compatible endpoint. Return the reply text.
// `who` is the user the call is made for. Users take turns for the shared endpoint.
// `onUsage` gets the token use that the endpoint reports, when it reports one. The evaluation script uses it.
export async function chat(messages, { model, maxTokens = 1500, who = '', onUsage = null } = {}) {
  const { endpoint, token } = config.llm;
  if (!endpoint || !token) throw new Error('API_Endpoint or token is missing in the env file');
  const body = {
    model: model || config.llm.model,
    messages,
    max_tokens: maxTokens,
    temperature: 0.1,
    // No reasoning step: it costs output tokens, and it can use all of max_tokens before the answer starts.
    reasoning: { enabled: false },
  };
  let data = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await takeTurn('llm', who, config.llm.minIntervalMs);
    let res;
    try {
      res = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
    } catch (err) {
      // A timeout is not retried: each try can take 180 seconds. A connection failure is retried.
      if (isTimeout(err) || attempt === 3) throw err;
      await sleep(retryWait(attempt));
      continue;
    }
    // The status is checked before the body is read. A retried answer leaves its body unread.
    if (res.status === 429) {
      await releaseBody(res);
      await sleep(15000);
      continue;
    }
    if (res.status >= 500 && attempt < 3) {
      await releaseBody(res);
      await sleep(retryWait(attempt));
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`LLM request failed with ${res.status}: ${text.slice(0, 300)}`);
    }
    // A connection that drops while the body of a successful answer is read is retried.
    let text;
    try {
      text = await res.text();
    } catch (err) {
      if (isTimeout(err) || attempt === 3) throw err;
      await sleep(retryWait(attempt));
      continue;
    }
    data = JSON.parse(text);
    break;
  }
  if (!data) throw new Error('LLM request failed after retries');

  if (onUsage && data.usage) onUsage(data.usage);
  const choice = data.choices[0];
  const text = (choice.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw new Error(`empty reply (finish_reason=${choice.finish_reason})`);
  return text;
}

// The JSON text of a reply that can have other text around it: the array, from the first "[" to the last "]".
// Some models send one object and no array when the request has one bookmark. With `single`, a "{" before the
// first "[" marks such a reply: the text from the first "{" to the last "}", in an array of one. A request with
// more bookmarks never takes this path, so a reply with one object for a batch stays a reply error and is retried.
function arrayText(text, single) {
  const array = text.indexOf('[');
  const object = text.indexOf('{');
  if (single && object !== -1 && (array === -1 || object < array)) return `[${text.slice(object, text.lastIndexOf('}') + 1)}]`;
  return text.slice(array, text.lastIndexOf(']') + 1);
}

// The entries of one item of the reply. Some models put an entry in an object keyed by its bookmark ID:
// {"17": {"id": 17, ...}}. Such an object has no "id", and each value is an entry whose "id" is its key.
// It gives those entries. Any other item is one entry.
function entriesOf(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || 'id' in item) return [item];
  const values = Object.entries(item);
  const keyed = values.length > 0 && values.every(([key, v]) => v && typeof v === 'object' && String(v.id) === key);
  return keyed ? values.map(([, v]) => v) : [item];
}

// Run fn() up to `attempts` times. Retry only when the reply cannot be read (ReplyError).
async function withReplyRetry(attempts, fn) {
  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ReplyError)) throw err;
      lastError = err;
    }
  }
  throw new Error(`could not read the model reply: ${lastError.message}`);
}

// Read the v2 reply. Returns a Map of id to an entry. A reply that is not an array, or that lists
// a bookmark twice, is refused so the caller can retry. A bad entry becomes "needs_review" for its bookmark.
// Entries for ids that were not sent are ignored.
export function parseRepliesV2(text, ids, folders, vocab, profile = null) {
  let entries;
  try {
    entries = JSON.parse(arrayText(text, ids.length === 1));
  } catch {
    throw new ReplyError('the reply is not valid JSON');
  }
  if (!Array.isArray(entries)) throw new ReplyError('the reply is not a JSON array');
  const wanted = new Set(ids);
  const result = new Map();
  for (const entry of entries.flatMap(entriesOf)) {
    const id = Number(entry?.id);
    if (!entry || typeof entry !== 'object' || !wanted.has(id)) continue;
    if (result.has(id)) throw new ReplyError(`bookmark ${id} is listed twice`);
    result.set(id, normalizeEntry(entry, folders, vocab, profile));
  }
  return result;
}

// The folder decision, and the tags split into existing, new and profile tags. Returns the entry the app keeps.
// `profile`: the snapshot of profile.contextFor, or null. See docs/profile-plan.md, section 7.2, for the order of the tag checks.
function normalizeEntry(e, folders, vocab, profile) {
  const reason = (typeof e.reason === 'string' ? e.reason.trim() : '').slice(0, 300) || 'The model gave no reason.';
  const unsure = (why) => ({
    status: 'needs_review',
    folder: { action: 'none', name: null },
    existingTags: [],
    newTags: [],
    profileTags: [],
    reason: why ?? reason,
  });
  const f = e.folder && typeof e.folder === 'object' ? e.folder : {};
  const name = typeof f.name === 'string' ? f.name.trim() : '';
  let folder;
  if (f.action === 'existing') {
    const match = folders.find((x) => x === name);
    if (!match) return unsure('The model named a folder that does not exist.');
    folder = { action: 'existing', name: match };
  } else if (f.action === 'propose') {
    if (!name || name.length > config.limits.folderName) return unsure('The model proposed a folder without a usable name.');
    // A proposal that matches an existing folder, ignoring case, is an existing folder.
    const match = folders.find((x) => x.toLowerCase() === name.toLowerCase());
    folder = match ? { action: 'existing', name: match } : { action: 'propose', name };
  } else if (f.action === 'none') {
    folder = { action: 'none', name: null };
  } else {
    return unsure();
  }

  // 1. All tags of the two lists. A tag that apply would refuse (too long, or with a comma) is dropped: the
  //    review selects the new tags, so a bad tag would make the card fail in "Apply all". No duplicates.
  const distinct = [];
  for (const t of [...listOf(e.tags?.existing), ...listOf(e.tags?.new)]) {
    if (!validTag(t)) continue;
    if (!distinct.some((d) => d.toLowerCase() === t.toLowerCase())) distinct.push(t);
  }
  // 2. The entries that the model used: only a text that is exactly the key of an active entry. The first 2 stay.
  const used = [];
  if (profile && Array.isArray(e.context)) {
    for (const key of e.context) {
      if (typeof key === 'string' && profile.byKey.has(key) && !used.includes(key) && used.length < 2) used.push(key);
    }
  }
  // 3 to 5. Each used entry that has a tag gives its tag: the app takes the tag from the snapshot, and the model
  // does not have to repeat it. A reserved tag is the tag of an entry of the user, active or not. In the lists
  // of the model it is dropped, and it never becomes a topic tag. The first 4 other tags are the topic tags.
  const reserved = profile?.reserved ?? new Set();
  const profileTags = [];
  for (const key of used) {
    const entry = profile.byKey.get(key);
    if (entry.tag) profileTags.push({ tag: entry.tag, entryId: entry.id, entryName: entry.name });
  }
  const topic = [];
  for (const t of distinct) {
    if (!reserved.has(t.toLowerCase()) && topic.length < 4) topic.push(t);
  }
  // A topic tag that is in the known list keeps the list's spelling.
  const existingTags = [];
  const newTags = [];
  for (const t of topic) {
    const known = vocab.find((v) => v.toLowerCase() === t.toLowerCase());
    if (known) existingTags.push(known);
    else newTags.push(t);
  }
  // Only a bookmark with a folder can be ready. "none" always needs review.
  const status = e.status === 'ready' && folder.action !== 'none' ? 'ready' : 'needs_review';
  return { status, folder, existingTags, newTags, profileTags, reason };
}

// True when apply accepts the text of the tag.
function validTag(tag) {
  try {
    checkTagFormat([tag]);
    return true;
  } catch {
    return false;
  }
}

// The text strings of a list. Other values are ignored.
function listOf(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean);
}

// Ask the model for the v2 suggestions. Retry once when the reply cannot be read.
// `profile`: the snapshot of profile.contextFor for this user, or null.
export async function classifyV2(batch, folders, vocab, { model, attempts = 2, who, profile = null, onUsage = null } = {}) {
  const messages = buildMessagesV2(batch, folders, vocab, profile);
  const ids = batch.map((b) => b.id);
  return withReplyRetry(attempts, async () => {
    const replies = parseRepliesV2(await chat(messages, { model, maxTokens: maxTokensV2(profile), who, onUsage }), ids, folders, vocab, profile);
    // The code adds the rules that do not need the model (rules.js). Hebrew titles get the Hebrew tag.
    const out = new Map(replies);
    for (const b of batch) if (out.has(b.id)) out.set(b.id, addHebrewTag(out.get(b.id), b.title, vocab, profile?.reserved, b.currentTags));
    return out;
  });
}
