// The routes of the Raindrop approval (OAuth): the start and the callback.
import { randomBytes } from 'node:crypto';
import { config } from './config.js';
import * as bookmarks from './bookmarks.js';
import { serialize } from './util.js';
import { currentUser } from './identity.js';
import { authorizeUrl, connect, exchangeCode, generation } from './oauth.js';
import { beginConnectionChange } from './sync.js';
import { indexOn } from './embed-index.js';
import { sendJson } from './http.js';

const STATE_MS = 10 * 60 * 1000;
const MAX_STATES = 5; // the most open approvals for one user (#76)

// Remove the expired approvals of all users, and make room for one more approval of this user.
// Without this, an approval that never comes back stays in memory until a restart.
function sweepStates(svc, userId) {
  const now = Date.now();
  const own = [];
  for (const [state, entry] of svc.states) {
    if (now - entry.at > STATE_MS) svc.states.delete(state);
    else if (entry.userId === userId) own.push([state, entry.at]);
  }
  own.sort((a, b) => a[1] - b[1]);
  for (const [state] of own.slice(0, Math.max(0, own.length + 1 - MAX_STATES))) svc.states.delete(state);
}

// Start the Raindrop approval for the signed-in user.
export function oauthStart(req, res, svc) {
  const userId = currentUser(req);
  if (!userId) return sendJson(res, 401, { error: 'Sign in first.' });
  sweepStates(svc, userId);
  const state = randomBytes(24).toString('hex');
  svc.states.set(state, { userId, at: Date.now(), gen: generation(svc, userId) });
  res.writeHead(302, { Location: authorizeUrl(state) });
  res.end();
}

// Raindrop sends the browser here after the approval.
export async function oauthCallback(url, req, res, svc) {
  const failed = url.searchParams.get('error');
  if (failed) {
    res.writeHead(302, { Location: `/?oauth_error=${encodeURIComponent(failed)}` });
    return res.end();
  }
  const state = url.searchParams.get('state') ?? '';
  const entry = svc.states.get(state);
  svc.states.delete(state); // each approval can be used once
  if (!entry || Date.now() - entry.at > STATE_MS) return sendJson(res, 400, { error: 'Unknown or old approval. Try again.' });
  // The approval must finish as the user that started it. Admintools sends only the email,
  // so the check binds the user, not one browser session.
  if (currentUser(req) !== entry.userId) return sendJson(res, 403, { error: 'This approval belongs to another user.' });
  // A disconnect after the approval started cancels it, including during the code exchange.
  const changed = () => sendJson(res, 409, { error: 'The connection changed. Start the approval again.' });
  if (generation(svc, entry.userId) !== entry.gen) return changed();
  const code = url.searchParams.get('code');
  if (!code) return sendJson(res, 400, { error: 'Raindrop sent no code.' });

  const tokens = await exchangeCode(code);
  if (generation(svc, entry.userId) !== entry.gen) return changed();
  // The embedding vectors are stored rows too, also without the stored copy. They belong to the old connection.
  if (config.bookmarkStore || indexOn(svc)) {
    // A new connection starts with an empty stored copy. Rows of an earlier connection (for example one that
    // Raindrop revoked) must not show for another Raindrop account. The delete and the new connection are
    // one queue turn, in this order. No other turn writes the copy in between, and a read cannot see the new
    // tokens while the old rows exist. The generation is checked again, because the turn can wait for a long time.
    const connected = await serialize(entry.userId, async () => {
      // No sync starts until the new tokens are saved: connect() changes the generation first.
      const end = beginConnectionChange(svc, entry.userId);
      try {
        if (generation(svc, entry.userId) !== entry.gen) return false;
        await svc.store.deleteBookmarkStore(entry.userId);
        // A disconnect can come during the delete. It does not use the queue. Connect only if nothing changed.
        if (generation(svc, entry.userId) !== entry.gen) return false;
        await connect(svc, entry.userId, tokens);
        bookmarks.forget(svc, entry.userId);
        return true;
      } finally {
        end();
      }
    });
    if (!connected) return changed();
  } else {
    await connect(svc, entry.userId, tokens);
    bookmarks.forget(svc, entry.userId);
  }
  res.writeHead(302, { Location: '/' });
  res.end();
}
