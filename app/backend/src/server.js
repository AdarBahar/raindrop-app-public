import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { config } from './config.js';
import { RequestError, serialize } from './util.js';
import { NotConnectedError } from './oauth.js';
import { indexOn } from './embed-index.js';
import { readJson, sendFile, sendJson, staticFile } from './http.js';
import { oauthCallback, oauthStart } from './oauth-routes.js';
import { api, forgetUserState, goLink } from './api-routes.js';
import { FRAME_ORIGINS } from './video.js';

// The modules of the server:
//  - http.js: the JSON answers, the JSON body of a request and the static files.
//  - oauth-routes.js: the start and the callback of the Raindrop approval.
//  - api-routes.js: the API routes and the link route.
// This file keeps the security headers, the CSRF check, the health check, the router and the error answers.

// The tests import readJson from this file.
export { readJson };

// The page loads only its own scripts, styles, fonts and API. No inline script, no third-party request.
// The one inline style is the colour of a domain tile (style attribute), so style attributes are allowed.
// The frames are the video players of the cards (video.js). Each one loads only after the user clicks "Play video" (docs/ui-elements.md, 5.2 6b).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  `frame-src ${FRAME_ORIGINS.join(' ')}`,
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

// Refuse writes that another site started. The browser marks these with Sec-Fetch-Site.
// Writes must also send JSON. A plain HTML form cannot send JSON, so it cannot write.
function writeAllowed(req) {
  if (req.method === 'GET') return true;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return String(req.headers['content-type'] ?? '').startsWith('application/json');
}

// The check has a deadline. A full pool or a stalled database gives 503, not a hang.
const HEALTH_MS = 2000;
async function healthz(res, svc) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('health check timed out')), HEALTH_MS);
  });
  try {
    await Promise.race([svc.store.ping(), deadline]);
    return sendJson(res, 200, { ok: true });
  } catch {
    return sendJson(res, 503, { ok: false });
  } finally {
    clearTimeout(timer);
  }
}

async function route(req, res, svc) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;

  // Health check for the deploy script. It needs no session. It reports only up or down.
  if (method === 'GET' && path === '/healthz') return healthz(res, svc);

  if (path.startsWith('/api/') && !writeAllowed(req)) {
    return sendJson(res, 403, { error: 'This request must come from this app and send JSON.' });
  }

  if (method === 'GET' && path === '/') return sendFile(res, join(config.frontendDir, 'index.html'));
  if (method === 'GET' && path.startsWith('/static/')) return staticFile(res, path.slice('/static/'.length));
  if (method === 'GET' && path === '/oauth/start') return oauthStart(req, res, svc);
  if (method === 'GET' && path === '/oauth/callback') return oauthCallback(url, req, res, svc);
  if (method === 'GET' && path.startsWith('/go/')) return goLink(path, req, res, svc);
  if (path.startsWith('/api/')) return api(method, path, url, req, res, svc);
  return sendJson(res, 404, { error: 'not found' });
}

// Raindrop revoked the authorization of a user (oauth.js calls this after it deleted the tokens). It works like a
// disconnect (plan, decision D8). It does not wait. The row delete takes a queue turn and checks the tokens again,
// because the user can connect again before the turn runs.
// Without the stored copy, the embedding vectors are the only rows that this deletes.
function onRevoked(svc, userId) {
  if (!config.bookmarkStore && !indexOn(svc)) return;
  forgetUserState(svc, userId);
  serialize(userId, async () => {
    if (await svc.store.getTokens(userId)) return;
    await svc.store.deleteBookmarkStore(userId);
  }).catch((err) => console.error(`Could not delete the stored copy of ${userId} after a revoke:`, err.message));
}

// Build the HTTP server. Errors become JSON. A missing Raindrop connection gives 409.
// An unexpected error gives a generic 500 with a reference. The full error goes to the server log
// with the same reference, so the log entry can be found from the message in the browser.
export function createApp(svc) {
  svc.onRevoked ??= (userId) => onRevoked(svc, userId);
  return createServer(async (req, res) => {
    // No other site may show the app in a frame (#73). writeHead keeps these headers on every response.
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    try {
      await route(req, res, svc);
    } catch (err) {
      if (res.headersSent) return res.end();
      if (err instanceof RequestError) return sendJson(res, err.status, { error: err.message });
      if (err instanceof NotConnectedError) return sendJson(res, 409, { error: err.message, connect: true });
      const ref = randomBytes(4).toString('hex');
      console.error(`[${ref}] ${req.method} ${req.url}:`, err);
      sendJson(res, 500, { error: `Something went wrong. Reference: ${ref}.` });
    }
  });
}
