// Unit tests for createAppContext / createContextStore (task 910). The store is in memory; no network. Run: node test/contextStore.test.mjs
import assert from 'node:assert/strict';
import { createAppContext, identityContextVals } from '../src/contextStore.js';

// In-memory stand-in with the same surface as createContextStore.
function memStore() {
  const rows = new Map(); const calls = [];
  const SO = new Set(['useremail', 'userid', 'firstname', 'lastname', 'role_id', 'session_iat']);
  const vals = (e) => (rows.get(e) || (rows.set(e, {}), rows.get(e)));
  return {
    rows, calls,
    async get(e) { return { ...vals(e) }; },
    async setVals(e, v) { calls.push(['set', e, v]); for (const { param_name, param_val } of v) vals(e)[param_name] = param_val; },
    async clearVals(e, names, { keepServerOwned = true } = {}) {
      calls.push(['clear', e, names, keepServerOwned]);
      for (const k of Object.keys(vals(e))) if ((!names || names.includes(k)) && !(keepServerOwned && SO.has(k.toLowerCase()))) delete vals(e)[k];
    },
    async startSession(e, v) { calls.push(['start', e]); rows.set(e, Object.fromEntries(v.map((x) => [x.param_name, x.param_val]))); },
    async sessionIat(e) { calls.push(['iat', e]); const v = vals(e).session_iat; return v === undefined ? null : Number(v); }
  };
}
const PAUL = { id: 1, email: 'paul@example.com', first_name: 'Paul', last_name: 'C', role: 'admin' };
const res = () => { const r = { code: 200, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
const pass = async (ctx, iat, user = PAUL) => { let n = false; await ctx.sessionStart({ appUser: user, accessToken: { iat } }, {}, () => { n = true; }); return n; };
const act = async (ctx, action, extra = {}) => { const r = res(); await ctx.actions({ appUser: PAUL, body: { action, ...extra } }, r); return r; };
let passed = 0; const t = async (name, fn) => { await fn(); passed++; console.log('PASS ' + name); };
console.log = ((log) => (...a) => { if (!String(a[0]).startsWith('[context]')) log(...a); })(console.log); console.error = () => {};

await t('identity values mirror wf-server: userID, userEmail, firstName, lastName, role_id; empties dropped', async () => {
  assert.deepEqual(identityContextVals({ ...PAUL, last_name: null }), [
    { param_name: 'userEmail', param_val: 'paul@example.com' }, { param_name: 'userID', param_val: '1' },
    { param_name: 'firstName', param_val: 'Paul' }, { param_name: 'role_id', param_val: 'admin' }]);
  assert.equal(identityContextVals(PAUL, 7).find((v) => v.param_name === 'account_id').param_val, '7');
});
await t('first request of a sign-in clears old values and sets identity + session_iat', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { stale: 'x', session_iat: '100' });
  const ctx = createAppContext({ appKey: 'support' }, { store: s });
  assert.ok(await pass(ctx, 200));
  assert.deepEqual(s.rows.get(PAUL.email), { userEmail: 'paul@example.com', userID: '1', firstName: 'Paul', lastName: 'C', role_id: 'admin', session_iat: '200' });
});
await t('same iat again: no store call at all (cached)', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a' }, { store: s });
  await pass(ctx, 200); const n = s.calls.length; await pass(ctx, 200); await pass(ctx, 150);
  assert.equal(s.calls.length, n);
});
await t('after a restart the stored iat is read: same token does not reset, a newer one does', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { session_iat: '200', keep: 'y' });
  await pass(createAppContext({ appKey: 'a' }, { store: s }), 200);
  assert.equal(s.rows.get(PAUL.email).keep, 'y');
  await pass(createAppContext({ appKey: 'a' }, { store: s }), 300);
  assert.equal(s.rows.get(PAUL.email).keep, undefined);
});
await t('parallel requests of one page start one session', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a' }, { store: s });
  await Promise.all([pass(ctx, 500), pass(ctx, 500), pass(ctx, 500)]);
  assert.equal(s.calls.filter((c) => c[0] === 'start').length, 1);
});
await t('a store failure never blocks the request and is retried next time', async () => {
  const s = memStore(); const real = s.startSession; let fail = true;
  s.startSession = async (...a) => { if (fail) { fail = false; throw new Error('n8n down'); } return real(...a); };
  const ctx = createAppContext({ appKey: 'a' }, { store: s });
  assert.ok(await pass(ctx, 600)); assert.ok(await pass(ctx, 600));
  assert.equal(s.rows.get(PAUL.email).session_iat, '600');
});
await t('no appUser or no iat: skipped', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a' }, { store: s });
  assert.ok(await pass(ctx, undefined)); assert.ok(await pass(ctx, 1, null)); assert.equal(s.calls.length, 0);
});
await t('setvals stores values, fills {{value}}, and drops server-owned and malformed keys', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a' }, { store: s });
  const r = await act(ctx, { action: 'setVals', values: { client_id: '{{value}}', userEmail: 'evil@x.com', 'bad key': '1', session_iat: '9' } }, { value: '42' });
  assert.deepEqual(r.body, { success: true, updates: [] });
  assert.deepEqual(s.rows.get(PAUL.email), { client_id: '42' });
});
await t('the action may arrive as a JSON string', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a' }, { store: s });
  await act(ctx, JSON.stringify({ action: 'setvals', values: { a: '1' } }));
  assert.equal(s.rows.get(PAUL.email).a, '1');
});
await t('clearvals named keys and clear_all keep identity values', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { a: '1', b: '2', userEmail: 'paul@example.com', session_iat: '5' });
  const ctx = createAppContext({ appKey: 'a' }, { store: s });
  await act(ctx, { action: 'clearvals', values: ['a', 'userEmail'] });
  assert.deepEqual(s.rows.get(PAUL.email), { b: '2', userEmail: 'paul@example.com', session_iat: '5' });
  await act(ctx, { action: 'clearVals', clear_all: true });
  assert.deepEqual(s.rows.get(PAUL.email), { userEmail: 'paul@example.com', session_iat: '5' });
});
await t('logout clears everything and redirects to the Access logout', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a', logoutUrl: '/cdn-cgi/access/logout', loginPath: '/x' }, { store: s });
  await pass(ctx, 700); await act(ctx, { action: 'setvals', values: { a: '1' } });
  const r = await act(ctx, { action: 'logout' });
  assert.deepEqual(r.body, { success: true, redirectUrl: '/cdn-cgi/access/logout' });
  assert.deepEqual(s.rows.get(PAUL.email), {});
  await pass(ctx, 700);                           // a still-valid token after log-out starts over cleanly instead of staying empty
  assert.equal(s.rows.get(PAUL.email).userEmail, 'paul@example.com');
});
await t('no verified email: 401, nothing touched; logout still redirects', async () => {
  const s = memStore(); const ctx = createAppContext({ appKey: 'a', loginPath: '/clients' }, { store: s });
  const r = res(); await ctx.actions({ body: { action: { action: 'setvals', values: { a: '1' } } } }, r);
  assert.equal(r.code, 401);
  const r2 = res(); await ctx.actions({ body: { action: { action: 'logout' } } }, r2);
  assert.equal(r2.body.redirectUrl, '/clients'); assert.equal(s.calls.length, 0);
});
await t('redirect only to a same-origin path', async () => {
  const ctx = createAppContext({ appKey: 'a' }, { store: memStore() });
  assert.equal((await act(ctx, { action: 'redirect', payload: { url: '/clients?x=1' } })).body.redirectUrl, '/clients?x=1');
  for (const url of ['//evil.com', '/\\evil.com', 'https://evil.com']) assert.equal((await act(ctx, { action: 'redirect', redirectUrl: url })).body.redirectUrl, undefined);
});
await t('a store failure answers 500', async () => {
  const s = memStore(); s.setVals = async () => { throw new Error('down'); };
  assert.equal((await act(createAppContext({ appKey: 'a' }, { store: s }), { action: 'setvals', values: { a: '1' } })).code, 500);
});
await t('missing action payload: 400', async () => {
  assert.equal((await act(createAppContext({ appKey: 'a' }, { store: memStore() }), undefined)).code, 400);
});
await t('hydrateParams: stored fills gaps, browser wins for ordinary keys, identity only from the store, session_iat hidden', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { client_id: '3', year: '2025', userEmail: 'paul@example.com', role_id: 'admin', session_iat: '9' });
  const ctx = createAppContext({ appKey: 'a' }, { store: s });
  const p = await ctx.hydrateParams({ appUser: PAUL }, { year: '2026', userEmail: 'evil@x.com', ROLE_ID: 'god', template_page: 'x' });
  assert.deepEqual(p, { client_id: '3', year: '2026', template_page: 'x', userEmail: 'paul@example.com', role_id: 'admin' });
});
await t('hydrateParams: stored values are cached, and a setvals/clearvals/logout drops the cache', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { a: '1' });
  let reads = 0; const get = s.get; s.get = async (e) => { reads++; return get(e); };
  const ctx = createAppContext({ appKey: 'a' }, { store: s }); const req = { appUser: PAUL };
  await ctx.hydrateParams(req, {}); await ctx.hydrateParams(req, {}); assert.equal(reads, 1);
  await act(ctx, { action: 'setvals', values: { a: '2' } });
  assert.equal((await ctx.hydrateParams(req, {})).a, '2'); assert.equal(reads, 2);
  await act(ctx, { action: 'clearvals', values: ['a'] });
  assert.equal((await ctx.hydrateParams(req, {})).a, undefined);
});
await t('hydrateParams: a read that started before a write does not cache the old values', async () => {
  const s = memStore(); s.rows.set(PAUL.email, { a: '1' });
  let release; const get = s.get; s.get = async (e) => { const v = await get(e); await new Promise((r) => { release = r; }); return v; };
  const ctx = createAppContext({ appKey: 'a' }, { store: s }); const req = { appUser: PAUL };
  const slow = ctx.hydrateParams(req, {}); await new Promise((r) => setImmediate(r));
  await act(ctx, { action: 'setvals', values: { a: '2' } });
  release(); assert.equal((await slow).a, '1');
  s.get = get; assert.equal((await ctx.hydrateParams(req, {})).a, '2');
});
await t('hydrateParams: no email or an unreadable store gives the browser values minus identity keys', async () => {
  const s = memStore(); s.get = async () => { throw new Error('down'); };
  const ctx = createAppContext({ appKey: 'a' }, { store: s });
  assert.deepEqual(await ctx.hydrateParams({ appUser: PAUL }, { a: '1', userID: '99' }), { a: '1' });
  assert.deepEqual(await ctx.hydrateParams({}, { a: '1', firstName: 'X' }), { a: '1' });
});
console.log(`\n${passed} passed`);
