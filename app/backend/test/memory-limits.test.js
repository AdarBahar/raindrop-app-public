// Limits on the shared memory of one user: bulk jobs (#75) and open Raindrop approvals (#76).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_JOBS, jobs, newJob, storeJob } from '../src/bulk-jobs.js';
import { startUndo } from '../src/bulk-undo.js';
import { oauthStart } from '../src/oauth-routes.js';

function job(userId, { finishedAt = 0, undoing = false } = {}) {
  const j = newJob(userId, 'move', 1, { restored: new Set(), undoing });
  if (finishedAt) { j.status = 'done'; j.finishedAt = finishedAt; }
  return j;
}

test('a user keeps at most MAX_JOBS jobs; the oldest finished job goes first', () => {
  const svc = {};
  const now = Date.now();
  const first = job('a', { finishedAt: now - 5000 });
  storeJob(svc, first);
  for (let i = 1; i < MAX_JOBS; i += 1) storeJob(svc, job('a', { finishedAt: now - 1000 + i }));
  assert.equal(jobs(svc).size, MAX_JOBS);
  const next = job('a');
  storeJob(svc, next);
  assert.equal(jobs(svc).size, MAX_JOBS);
  assert.equal(jobs(svc).has(first.id), false);
  assert.equal(jobs(svc).has(next.id), true);
});

test('running jobs and jobs with a running undo are never removed; when no job can go, the start is refused', () => {
  const svc = {};
  const busy = job('a', { finishedAt: Date.now() - 9000, undoing: true });
  storeJob(svc, busy);
  for (let i = 1; i < MAX_JOBS; i += 1) storeJob(svc, job('a'));
  assert.throws(() => storeJob(svc, job('a')), (err) => err.status === 429);
  assert.equal(jobs(svc).has(busy.id), true);
  assert.equal(jobs(svc).size, MAX_JOBS);
});

test('the limit counts each user alone', () => {
  const svc = {};
  for (let i = 0; i < MAX_JOBS; i += 1) storeJob(svc, job('a'));
  const other = job('b');
  storeJob(svc, other);
  assert.equal(jobs(svc).has(other.id), true);
  assert.equal(jobs(svc).size, MAX_JOBS + 1);
});

test('an undo of a job that finished more than an hour ago does not remove that job', async () => {
  const svc = {};
  const original = job('a', { finishedAt: Date.now() - 2 * 60 * 60 * 1000 });
  original.changes.push({ id: 1, before: { folder: -1, tags: [] }, after: { folder: 10, tags: [] } });
  jobs(svc).set(original.id, original);
  const never = () => new Promise(() => {}); // the undo stays running, so the original stays marked
  await startUndo(svc, 'a', original.id, never);
  assert.equal(jobs(svc).get(original.id), original);
  assert.equal(original.undoing, true);
});

function start(svc, email) {
  const res = { status: 0, writeHead(s) { this.status = s; }, end() {} };
  oauthStart({ headers: { 'x-admintools-email': email } }, res, svc);
  return res.status;
}

test('a new approval removes the expired approvals of all users', () => {
  const old = Date.now() - 11 * 60 * 1000;
  const svc = { states: new Map([['s1', { userId: 'a@x.test', at: old }], ['s2', { userId: 'b@x.test', at: old }]]), generations: new Map() };
  assert.equal(start(svc, 'c@x.test'), 302);
  assert.equal(svc.states.size, 1);
  assert.equal([...svc.states.values()][0].userId, 'c@x.test');
});

test('a user keeps at most five open approvals; the oldest goes first', () => {
  const svc = { states: new Map(), generations: new Map() };
  for (let i = 0; i < 5; i += 1) start(svc, 'a@x.test');
  const oldest = [...svc.states.keys()][0];
  svc.states.get(oldest).at -= 1000;
  start(svc, 'b@x.test');
  start(svc, 'a@x.test');
  const own = [...svc.states.values()].filter((e) => e.userId === 'a@x.test');
  assert.equal(own.length, 5);
  assert.equal(svc.states.has(oldest), false);
  assert.equal(svc.states.size, 6);
});
