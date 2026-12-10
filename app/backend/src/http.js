// The HTTP helpers of the server: JSON answers, the JSON body of a request and the static files.
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { config } from './config.js';
import { RequestError } from './util.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};
export function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// The JSON body of a request. One decoder reads all the chunks, so a character whose bytes are in two
// chunks stays whole. Exported for the tests.
export async function readJson(req) {
  const decoder = new TextDecoder();
  let raw = '';
  for await (const chunk of req) {
    raw += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    if (raw.length > 65536) throw new RequestError(413, 'The request is too large.');
  }
  raw += decoder.decode();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new RequestError(400, 'The request body is not valid JSON.');
  }
}

export async function sendFile(res, file) {
  let data;
  try {
    data = await readFile(file);
  } catch (err) {
    // A missing file or a folder is a 404, not a server error.
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return sendJson(res, 404, { error: 'not found' });
    throw err;
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(data);
}

export async function staticFile(res, rel) {
  const file = normalize(join(config.frontendDir, rel));
  if (!file.startsWith(config.frontendDir + sep)) return sendJson(res, 404, { error: 'not found' });
  return sendFile(res, file);
}
