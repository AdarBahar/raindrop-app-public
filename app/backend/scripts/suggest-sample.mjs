// Make a new set for a blind check of the suggestions (docs/profile-plan.md, section 9).
//
//   node scripts/suggest-sample.mjs --from <old set.json> --out <new set.json> [--size 100] [--seed 20261210]
//
// The script reads the library of the token's account from Raindrop. It writes nothing to Raindrop, and it
// calls no model. The token is RAINDROP_TEST_TOKEN, from the environment or from app/backend/.env. It is the
// test token on the Raindrop developer page of your app.
//
// The new set:
//  - has no bookmark of the old set, so no label of the new set was made after a run of the model,
//  - has `size` bookmarks, picked at random with the seed, in proportion to the size of each folder, with at
//    least one bookmark from each folder while the size allows it (Unsorted is a folder here),
//  - has the folders and the known tags of the library now, as the app sends them,
//  - copies the profile and the gate limits (decision P7) of the old set,
//  - has empty labels. Label it with scripts/suggest-label.mjs before any run of scripts/suggest-eval.mjs.
// The script never writes over a file that exists, so it cannot remove labels.
// The set holds private bookmarks. Keep it in app/backend/data/, which git ignores.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { tagVocab } from '../src/listing.js';
import { fetchAllItems, fetchCollections } from '../src/raindrop-fetch.js';
import { sleep } from '../src/util.js';

// A small random generator with a seed (mulberry32), so the same seed gives the same set.
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The folder ID of a bookmark. -1 is Unsorted.
const folderOf = (item) => item.collection?.$id ?? -1;

// How many bookmarks each folder gives: at least one for each folder while the size allows it (the largest
// folders first), then the rest in proportion to the folder sizes, by the largest remainder.
export function allocate(sizes, size) {
  const total = [...sizes.values()].reduce((a, b) => a + b, 0);
  const want = Math.min(size, total);
  const order = [...sizes.keys()].sort((a, b) => sizes.get(b) - sizes.get(a) || a - b);
  const take = new Map(order.map((id) => [id, 0]));
  let left = want;
  for (const id of order) {
    if (left === 0) break;
    take.set(id, 1);
    left -= 1;
  }
  if (left > 0) {
    const room = (id) => sizes.get(id) - take.get(id);
    const roomTotal = order.reduce((n, id) => n + room(id), 0);
    const share = order.map((id) => ({ id, exact: (room(id) * left) / roomTotal }));
    for (const s of share) take.set(s.id, take.get(s.id) + Math.floor(s.exact));
    let rest = want - [...take.values()].reduce((a, b) => a + b, 0);
    share.sort((a, b) => (b.exact % 1) - (a.exact % 1) || a.id - b.id);
    for (const s of share) {
      if (rest === 0) break;
      if (room(s.id) > 0) { take.set(s.id, take.get(s.id) + 1); rest -= 1; }
    }
  }
  return take;
}

// Pick the bookmarks of the new set. `exclude`: the IDs of the old set.
export function pick(items, exclude, size, seed) {
  const random = seeded(seed);
  const byFolder = new Map();
  for (const item of items) {
    if (exclude.has(item._id)) continue;
    const id = folderOf(item);
    if (!byFolder.has(id)) byFolder.set(id, []);
    byFolder.get(id).push(item);
  }
  const take = allocate(new Map([...byFolder].map(([id, list]) => [id, list.length])), size);
  const picked = [];
  for (const [id, list] of [...byFolder].sort((a, b) => a[0] - b[0])) {
    // A shuffle with the seed (Fisher-Yates) on a copy in a fixed order.
    const copy = [...list].sort((a, b) => a._id - b._id);
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    picked.push(...copy.slice(0, take.get(id)));
  }
  return picked.sort((a, b) => a._id - b._id);
}

// The new set, in the format of scripts/suggest-eval.mjs.
// The set has no "rightEntries" key: an empty array means "No entry fits" in scripts/suggest-label.mjs,
// and only a missing key shows the entry box as not labelled.
export function buildSet(collections, items, old, size, seed) {
  const exclude = new Set(old.bookmarks.map((b) => b._id));
  const names = new Map(collections.map((c) => [c._id, c.title]));
  const bookmarks = pick(items, exclude, size, seed).map((item) => ({
    _id: item._id,
    title: item.title ?? '',
    link: item.link ?? '',
    note: item.note ?? '',
    excerpt: item.excerpt ?? '',
    tags: [...(item.tags ?? [])],
    collection: folderOf(item),
    currentFolder: names.get(folderOf(item)) ?? 'Unsorted',
    rightFolder: '',
  }));
  return {
    folders: collections.map((c) => [c._id, c.title]),
    knownTags: tagVocab({ items }),
    bookmarks,
    gate: old.gate,
    profile: old.profile,
    sample: { from: old.sampleOf ?? null, size, seed, made: new Date().toISOString(), excluded: exclude.size, library: items.length },
  };
}

// The test token: the environment first, then the env file of the app.
function testToken() {
  if (process.env.RAINDROP_TEST_TOKEN) return process.env.RAINDROP_TEST_TOKEN;
  const file = process.env.RAINDROP_ENV_FILE || join(dirname(fileURLToPath(import.meta.url)), '..', '.env');
  if (!existsSync(file)) return '';
  const line = readFileSync(file, 'utf8').split('\n').find((l) => l.trim().startsWith('RAINDROP_TEST_TOKEN='));
  return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '') : '';
}

// A read-only call to Raindrop with the test token, in the form that src/raindrop-fetch.js takes.
// It keeps the pause of the app between calls and waits after a 429 answer.
function readCall(token) {
  return async (svc, userId, method, path) => {
    if (method !== 'GET') throw new Error('this script only reads');
    for (let attempt = 0; attempt < 4; attempt++) {
      await sleep(config.raindrop.minIntervalMs);
      const res = await fetch(config.raindrop.apiBase + path, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000) });
      if (res.status === 429) { await sleep(15000); continue; }
      if (!res.ok) throw new Error(`Raindrop answered ${res.status} for ${path}`);
      return res.json();
    }
    throw new Error(`Raindrop answered 429 four times for ${path}`);
  };
}

function arg(name, fallback) {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : process.argv[at + 1];
}

async function main() {
  const from = arg('--from');
  const out = arg('--out');
  const size = Number(arg('--size', '100'));
  const seed = Number(arg('--seed', '20261210'));
  if (!from || !out || !Number.isInteger(size) || size < 1 || !Number.isInteger(seed)) {
    console.error('Usage: node scripts/suggest-sample.mjs --from <old set.json> --out <new set.json> [--size 100] [--seed 20261210]');
    process.exit(2);
  }
  if (existsSync(out)) {
    console.error(`${out} exists. The script does not write over a set, because the set can hold labels. Use a new name.`);
    process.exit(2);
  }
  const token = testToken();
  if (!token) {
    console.error('RAINDROP_TEST_TOKEN is not set (environment or app/backend/.env).');
    process.exit(2);
  }
  const old = JSON.parse(readFileSync(from, 'utf8'));
  const call = readCall(token);
  const user = await call(null, null, 'GET', '/user');
  console.error(`Account: ${user.user?.email ?? '(no email)'}. Reading the library...`);
  const collections = await fetchCollections(null, null, call);
  const items = await fetchAllItems(null, null, call, { onPage: (n) => process.stderr.write(`\r${n} bookmarks`) });
  process.stderr.write('\n');
  const set = buildSet(collections, items, { ...old, sampleOf: resolve(from) }, size, seed);
  writeFileSync(out, JSON.stringify(set, null, 1));
  const perFolder = new Map();
  for (const b of set.bookmarks) perFolder.set(b.collection, (perFolder.get(b.collection) ?? 0) + 1);
  const names = new Map([[-1, 'Unsorted'], ...set.folders]);
  console.log(`Wrote ${out}: ${set.bookmarks.length} bookmarks of ${items.length}, ${set.sample.excluded} of the old set left out, seed ${seed}.`);
  for (const [id, n] of [...perFolder].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${names.get(id) ?? `Folder #${id}`}`);
  console.log('Next: label the set with scripts/suggest-label.mjs. Do not run scripts/suggest-eval.mjs on it before the labels are done and frozen.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
