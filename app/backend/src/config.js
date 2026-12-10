import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = resolve(BACKEND, '..', 'frontend');

// Read KEY=VALUE lines. Missing file means no values.
function loadEnvFile(path) {
  const values = {};
  if (!existsSync(path)) return values;
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const at = line.indexOf('=');
    values[line.slice(0, at).trim()] = line.slice(at + 1).trim().replace(/^["']|["']$/g, '');
  }
  return values;
}

// Values from the real environment win over the env file. An empty value is a missing value: a line such as
// `llm_model=` gives the default, not an empty setting.
const envPath = process.env.RAINDROP_ENV_FILE || join(BACKEND, '.env');
const file = loadEnvFile(envPath);
const get = (name, fallback = '') => process.env[name] || file[name] || fallback;

const port = Number(get('PORT', '8100'));

// The release id. deploy/build-release.sh writes it into the release as VERSION. A dev checkout has none.
function versionOf() {
  const file = join(BACKEND, '..', '..', 'VERSION');
  if (!existsSync(file)) return 'dev';
  const text = readFileSync(file, 'utf8').trim();
  return /^[A-Za-z0-9._-]{1,64}$/.test(text) ? text : 'dev';
}

const embedEndpoint = get('embed_endpoint', 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const llmEndpoint = get('API_Endpoint', 'https://openrouter.ai/api/v1').replace(/\/+$/, '');

const logoutUrl = get('ADMINTOOLS_LOGOUT_URL'); // the Admintools sign-out page. Only https is accepted.

export const config = {
  host: '127.0.0.1',
  version: versionOf(),
  adminLogoutUrl: /^https:\/\/\S+$/.test(logoutUrl) ? logoutUrl : '',
  port,
  frontendDir: FRONTEND,
  database: {
    url: get('DATABASE_URL'), // runtime role, for the app
    adminUrl: get('DATABASE_ADMIN_URL'), // admin role, for migrations only
  },
  keyFile: get('DATA_KEY_FILE', join(BACKEND, 'data', '.key')),
  cacheMs: 5 * 60 * 1000,
  pageSize: 50,
  // The stored copy of the bookmarks (docs/bookmark-store-plan.md). Off: the app loads from Raindrop, as before.
  // On: the app reads the database copy and a full sync fills it. Turn it on only after the privacy decision (D6).
  bookmarkStore: get('BOOKMARK_STORE', 'off') === 'on',
  // The profile entries in the suggestion prompt (docs/profile-plan.md, PR 5). Off: the suggestions do not send
  // the entries and give no profile tags. The "My context" view works in both states. The gate failed the blind
  // check on 2026-12-10, so the setting stays off until a new blind check passes.
  profileInPrompt: get('PROFILE_IN_PROMPT', 'off') === 'on',
  sync: {
    writeTries: 3, // database writes of one accepted change before the change is left to the next sync
    writeRetryMs: 200, // wait between two of these writes
    tries: 3, // fetches of the snapshot before the sync fails
    retryWaitMs: 5000, // wait between two fetches of one sync
    emptyRecheckMs: 60 * 1000, // wait before an empty answer for a populated library is checked again
    timerMs: 15 * 60 * 1000, // the timer looks for due users this often
    staleMs: 20 * 60 * 60 * 1000, // a copy that is older than this gets a background sync
    spreadMs: 5000, // most random wait between the syncs of two users in one timer run
    statsMs: 60 * 60 * 1000, // the timer writes the summary log line this often
    failureAlert: 3, // an error goes to the log when a user reaches this number of failures in a row
  },
  listPageSizes: [25, 50, 100], // sizes the bookmark list accepts
  listPageDefault: 50,
  logRetentionDays: 90, // the change log keeps bookmark titles only this long
  bulkMax: 1000, // most bookmarks one bulk action can change
  bulkBatch: 100, // most ids in one bulk Raindrop call
  suggestBatch: 10, // most bookmarks in one model request for a batch suggestion
  limits: {
    searchLength: 200, // characters in the search box
    tagLength: 50, // characters in one tag
    tagsPerBookmark: 20,
    tagsPerFilter: 10, // tags in the tag filter
    folderName: 100, // characters in a folder name
    noteLength: 10000, // characters in the note of a bookmark
    // The profile of a user (docs/profile-plan.md, section 5).
    profileEntries: 40, // entries for each user
    profileName: 60, // characters in the name of an entry
    profileDescription: 300, // characters in the description of a project or an interest
    profileAbout: 600, // characters in the text about the user
    profileBudget: 8000, // characters of the JSON text of the active entries that goes to the model
  },
  raindrop: {
    apiBase: get('RAINDROP_API_BASE', 'https://api.raindrop.io/rest/v1'),
    oauthBase: get('RAINDROP_OAUTH_BASE', 'https://raindrop.io/oauth'),
    clientId: get('RAINDROP_CLIENT_ID'),
    clientSecret: get('RAINDROP_CLIENT_SECRET'),
    redirectUri: get('RAINDROP_REDIRECT_URI', `http://127.0.0.1:${port}/oauth/callback`),
    minIntervalMs: 700, // keeps each user under 120 calls per minute
  },
  // The chat endpoint for the folder and tag suggestions (src/llm.js). The default is OpenRouter. When `token` is
  // not set and the chat endpoint is the embeddings endpoint, the chat uses the embeddings key (embed_token).
  // A different endpoint never gets that key.
  llm: {
    endpoint: llmEndpoint,
    token: get('token') || (llmEndpoint === embedEndpoint ? get('embed_token') : ''),
    // The cheapest model that gives usable JSON for this task (OpenRouter prices of 2026-12-09:
    // USD 0.024 in and 0.144 out for each million tokens). One request costs less than USD 0.001.
    model: get('llm_model', 'qwen/qwen4-35b-a3b'), // one bookmark, in the editor
    batchModel: get('llm_model_batch', get('llm_model', 'qwen/qwen4-35b-a3b')), // up to suggestBatch bookmarks in one request
    minIntervalMs: 1000, // the pause between two requests. A 429 answer adds a pause of 15 seconds.
    retryWaitMs: 2000, // the pause before the next try of a failed request (connection failure or 5xx)
  },
  // The embeddings endpoint, for the semantic search (src/embeddings.js). It is separate from the chat endpoint,
  // because the chat endpoint has no embeddings route. Without embed_token, the embeddings are off.
  embed: {
    endpoint: embedEndpoint,
    token: get('embed_token'),
    model: get('embed_model', 'baai/bge-m3'),
    batch: 64, // most texts in one request
    textLength: 4000, // characters of one text that go to the model
    timeoutMs: 30000,
    retryWaitMs: 2000, // the pause before the next try of a failed request (connection failure or 5xx)
    rateWaitMs: 15000, // the pause after a 429 answer
    indexIntervalMs: 60 * 1000, // the index job of one user runs at most this often (src/embed-index.js)
    indexRetryMs: 5 * 60 * 1000, // the wait before the next run after a failed run
    // The semantic search (src/semantic.js).
    queryTimeoutMs: 5000, // the request for the vector of a search text has one try and this timeout
    queryCache: 100, // the vectors of the last search texts of one user that stay in memory
    queryCacheMs: 10 * 60 * 1000, // and the time that one of them stays
    vectorCacheMs: 60 * 1000, // the stored vectors of a user stay in memory for this time
    // A bookmark is related to the search text when its cosine similarity is at least minScore and at most
    // relatedMargin below the best score of the search. The scores of one model are near each other, and their
    // level changes with the search text, so a fixed limit alone gives 0 results for one text and 90 for the
    // next. The values come from a measurement with 868 real bookmarks and baai/bge-m3 (2026-12-02).
    minScore: 0.45,
    relatedMargin: 0.05,
    relatedMax: 20, // most hits by meaning in one search
  },
};
