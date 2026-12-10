// The embeddings client, for the semantic search. It sends texts to an OpenAI-compatible embeddings endpoint
// and returns one vector for each text. Nothing is stored here.
import { config } from './config.js';
import { isTimeout, releaseBody, sleep } from './util.js';

const TRIES = 4;

// An error answer of the endpoint. The message can have text of the endpoint, and an endpoint can repeat its
// input there. So a log of a background job writes only the status, never the message.
export class EmbedError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'EmbedError';
    this.status = status;
  }
}

// The caller stopped the request (keepGoing returned false). No more text goes to the endpoint.
export class EmbedStopped extends Error {}

// True when the endpoint, the token and the model are set. Without them, the search uses words only.
export function embedEnabled() {
  const { endpoint, token, model } = config.embed;
  return Boolean(endpoint && token && model);
}

// The pause before the next try of a failed request. It grows with each try. The tests set it to zero.
function retryWait(attempt) {
  return config.embed.retryWaitMs * (attempt + 1);
}

// Send one request with at most config.embed.batch texts. Return the parsed answer.
// Retry rules, the same as chat() in llm.js: a connection failure, a 5xx error and a 429 answer are retried,
// up to 4 tries in total. A timeout and the other 4xx errors are not retried.
// keepGoing is asked before each try, also after the pause of a retry. When it returns false, the request
// ends with EmbedStopped and the texts are not sent again.
// limits.tries and limits.timeoutMs replace the 4 tries and the timeout of the settings. The search uses them.
async function request(texts, keepGoing, limits = {}) {
  const { endpoint, token, model, rateWaitMs } = config.embed;
  const tries = limits.tries ?? TRIES;
  const timeoutMs = limits.timeoutMs ?? config.embed.timeoutMs;
  for (let attempt = 0; attempt < tries; attempt++) {
    const last = attempt === tries - 1;
    if (keepGoing && !keepGoing()) throw new EmbedStopped('The embeddings request was stopped.');
    let res;
    try {
      res = await fetch(`${endpoint}/embeddings`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts, encoding_format: 'float' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (isTimeout(err) || last) throw err;
      await sleep(retryWait(attempt));
      continue;
    }
    // The status is checked before the body is read. A retried answer leaves its body unread.
    if (res.status === 429 && !last) {
      await releaseBody(res);
      await sleep(rateWaitMs);
      continue;
    }
    if (res.status >= 500 && !last) {
      await releaseBody(res);
      await sleep(retryWait(attempt));
      continue;
    }
    if (!res.ok) {
      const text = await res.text();
      throw new EmbedError(`Embeddings request failed with ${res.status}: ${text.slice(0, 300)}`, res.status);
    }
    // A connection that drops while the body of a successful answer is read is retried.
    let text;
    try {
      text = await res.text();
    } catch (err) {
      if (isTimeout(err) || last) throw err;
      await sleep(retryWait(attempt));
      continue;
    }
    return JSON.parse(text);
  }
  throw new Error('Embeddings request failed after retries');
}

// The vectors of one answer, in the order of the texts. The answer is checked: a wrong count, a vector that
// is not a list of numbers, or a vector with a different length is an error, so a bad vector is never stored.
function vectorsOf(data, count) {
  // An endpoint can send an error with the status 200.
  if (data?.error) throw new EmbedError(`Embeddings request failed: ${String(data.error.message ?? data.error).slice(0, 300)}`, 200);
  const rows = data?.data;
  if (!Array.isArray(rows) || rows.length !== count) throw new Error(`The embeddings answer must have ${count} vectors.`);
  // An answer with no index field at all is in the order of the texts. If one row has the field, each row
  // must have a correct one: a bad index is never replaced by the position, which can swap two vectors.
  const indexed = rows.some((row) => row?.index !== undefined);
  const vectors = new Array(count);
  for (const [at, row] of rows.entries()) {
    const index = indexed ? row?.index : at;
    const values = row?.embedding;
    if (!Number.isInteger(index) || index < 0 || index >= count || vectors[index]) throw new Error('The embeddings answer has a wrong index.');
    if (!Array.isArray(values) || values.length === 0 || !values.every(Number.isFinite)) {
      throw new Error('The embeddings answer has a vector that is not a list of numbers.');
    }
    vectors[index] = Float32Array.from(values);
  }
  return vectors;
}

// The first `length` characters of a text. A cut never divides a character that has two code units, such
// as an emoji: half of such a character is not valid Unicode, and an endpoint can refuse the full request.
function cut(text, length) {
  const part = text.slice(0, length);
  const last = part.charCodeAt(part.length - 1);
  return part.length < text.length && last >= 0xd800 && last <= 0xdbff ? part.slice(0, -1) : part;
}

// One vector (a Float32Array) for each text, in the same order. An empty list makes no request.
// A text that is longer than config.embed.textLength is cut. All vectors have the same length.
// opts.keepGoing: a function that the client asks before each try of each request. See request().
// opts.tries and opts.timeoutMs: other limits for each request. See request().
export async function embed(texts, { keepGoing = null, tries, timeoutMs } = {}) {
  if (!embedEnabled()) throw new Error('embed_token is missing in the env file');
  const { batch, textLength } = config.embed;
  const vectors = [];
  for (let start = 0; start < texts.length; start += batch) {
    // An empty text is refused by some models, so it goes as one space.
    const part = texts.slice(start, start + batch).map((t) => cut(String(t ?? ''), textLength) || ' ');
    vectors.push(...vectorsOf(await request(part, keepGoing, { tries, timeoutMs }), part.length));
  }
  if (vectors.some((v) => v.length !== vectors[0].length)) throw new Error('The embeddings answer has vectors of different lengths.');
  return vectors;
}
