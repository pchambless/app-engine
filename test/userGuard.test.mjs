// Unit tests for createUserGuard (task 909). lookup and touch are stubbed; no network. Run: node test/userGuard.test.mjs
import assert from 'node:assert/strict';
import { createUserGuard } from '../src/userGuard.js';

const PAUL = { id: 1, email: 'paul@example.com', first_name: 'Paul', last_name: 'C', role: 'admin' };
let clock = 1_800_000_000_000; let lookups = 0; let touches = []; let failNext = false;
const users = new Map([[PAUL.email, PAUL]]);
const lookup = async (email) => { lookups++; if (failNext) { failNext = false; throw new Error('n8n down'); } return users.get(email) || null; };
const touch = async (id) => { touches.push(id); };
const guard = (opts = {}) => createUserGuard({ schema: 'support' }, { lookup, touch, now: () => clock, ...opts });
const run = async (g, accessUser) => { const req = { headers: {}, accessUser }; const res = { code: 200, status(c) { res.code = c; return res; }, type() { return res; }, send(b) { res.body = b; return res; } }; let nexted = false; await g(req, res, () => { nexted = true; }); return { req, res, nexted }; };
const tick = () => new Promise((r) => setImmediate(r));
let passed = 0; const t = async (name, fn) => { lookups = 0; touches = []; await fn(); passed++; console.log('PASS ' + name); };
console.warn = () => {}; console.error = () => {};

await t('a listed user passes and req.appUser carries id, name and role', async () => {
  const r = await run(guard(), 'paul@example.com');
  assert.ok(r.nexted); assert.deepEqual(r.req.appUser, PAUL);
  await tick(); assert.deepEqual(touches, [1]);
});
await t('a verified email with no row gets 403 and never next()', async () => {
  const r = await run(guard(), 'stranger@example.com');
  assert.equal(r.res.code, 403); assert.ok(!r.nexted); assert.match(r.res.body, /stranger@example\.com/);
  await tick(); assert.deepEqual(touches, []);
});
await t('no verified email (Access guard not mounted) gets 401 without a lookup', async () => {
  const r = await run(guard(), undefined); assert.equal(r.res.code, 401); assert.ok(!r.nexted); assert.equal(lookups, 0);
});
await t('results are cached for the ttl, then looked up again', async () => {
  const g = guard();
  await run(g, 'paul@example.com'); await run(g, 'paul@example.com'); await run(g, 'stranger@example.com'); await run(g, 'stranger@example.com');
  assert.equal(lookups, 2);
  clock += 60001; await run(g, 'paul@example.com'); assert.equal(lookups, 3);
});
await t('a removed user loses access once the cache expires', async () => {
  const g = guard(); users.set('temp@example.com', { ...PAUL, id: 2, email: 'temp@example.com' });
  assert.ok((await run(g, 'temp@example.com')).nexted);
  users.delete('temp@example.com'); clock += 60001;
  assert.equal((await run(g, 'temp@example.com')).res.code, 403);
});
await t('a lookup failure gets 503, is not cached, and the next request retries', async () => {
  const g = guard(); failNext = true;
  const r1 = await run(g, 'paul@example.com'); assert.equal(r1.res.code, 503); assert.ok(!r1.nexted);
  const r2 = await run(g, 'paul@example.com'); assert.ok(r2.nexted); assert.equal(lookups, 2);
});
await t('a failing last_seen_at stamp does not affect the request', async () => {
  const g = guard({ touch: async () => { throw new Error('write failed'); } });
  const r = await run(g, 'paul@example.com'); assert.ok(r.nexted); await tick();
});
await t('the schema must be a plain identifier (it is interpolated into SQL)', async () => {
  for (const schema of [undefined, '', 'support; drop table x', 'Support', 'a.b']) assert.throws(() => createUserGuard({ schema }));
  assert.doesNotThrow(() => createUserGuard({ schema: 'consulting' }));
});

console.log(`\n${passed} passed`);
