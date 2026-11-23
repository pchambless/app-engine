// App context store (task 910, option C of Task 907). Server-side context values for an app-engine app, kept in app_engine.context_store
// in the app's own database (through its server-query workflow), keyed by (app_key, verified email, param_name). The email is always the
// verified one (req.appUser, set by createUserGuard after createAccessGuard), never anything the browser sends.
//
//   app.use(createAccessGuard({ ... }));
//   app.use(createUserGuard(config));
//   const ctx = createAppContext(config);   // config.appKey; config.logoutUrl (apps.data.logoutUrl, e.g. /cdn-cgi/access/logout)
//   app.use(ctx.sessionStart);              // a new Access sign-in resets the user's values and sets the identity values
//   ctx.mount(app);                         // POST /api/actions: setvals, clearvals, logout, redirect
//   createApiRoutes(config, { context: ctx })   // /api/hydrate and /api/report get the stored values (ctx.hydrateParams)
//
// Session start: with Access there is no login event in the app. Every Access sign-in issues a token with a new iat, so the engine keeps
// the last iat seen per (app, email) in the reserved key session_iat (cached in memory). A request carrying a newer iat is a new session:
// every value of that user for this app is cleared and the identity values (identityContextVals) are written, in one statement.
// Identity keys and session_iat are server-owned: /api/actions drops them from any setvals or clearvals the browser sends.
import { callWorkflow } from './utils/n8nClient.js';

const SESSION_IAT = 'session_iat';
const SERVER_OWNED = new Set(['useremail', 'userid', 'firstname', 'lastname', 'role_id', SESSION_IAT]);
const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const LOCAL_PATH = /^\/(?![\/\\])/;          // same-origin path only: no //host or /\host open redirects

export const isServerOwnedKey = (key) => SERVER_OWNED.has(String(key || '').toLowerCase());
export const isContextKey = (name) => typeof name === 'string' && CONTEXT_KEY.test(name);
const withoutServerOwned = (items) => items.filter((i) => !isServerOwnedKey(typeof i === 'string' ? i : i?.param_name));

// The identity values a session starts with, from the app's users row (req.appUser). Mirrors wf-server's identityContextVals().
// role_id carries the app role name ('admin' | 'user'); account_id only where the app has one.
export function identityContextVals(user = {}, accountId) {
  return [
    ['userEmail', user.email], ['userID', user.id], ['account_id', accountId],
    ['firstName', user.first_name], ['lastName', user.last_name], ['role_id', user.role]
  ].filter(([, v]) => v !== null && v !== undefined && v !== '').map(([param_name, v]) => ({ param_name, param_val: String(v) }));
}

function parseAction(action) {
  if (typeof action !== 'string') return action || null;
  try { return JSON.parse(action); } catch { return null; }
}

// setvals values: { key: value } with {{value}} / {{selected_value}} filled from the control's value. Bad keys and empty values dropped.
function getSetVals(step, selected) {
  const vals = step?.payload?.vals || step?.vals || step?.values;
  if (!vals || typeof vals !== 'object' || Array.isArray(vals)) return [];
  const fill = (v) => (typeof v === 'string' ? v.replaceAll('{{value}}', selected ?? '').replaceAll('{{selected_value}}', selected ?? '') : v);
  return Object.entries(vals).filter(([k]) => isContextKey(k))
    .map(([param_name, v]) => ({ param_name, param_val: String(fill(v) ?? '') })).filter(({ param_val }) => param_val !== '');
}

const defaultQuery = (query, params) => callWorkflow('server-query', { query, params, source: 'server' });
const rowsOf = (r) => (Array.isArray(r) ? r : r ? [r] : []);

export function createContextStore({ appKey, query = defaultQuery }) {
  if (!appKey) throw new Error('createContextStore needs an appKey');
  const T = 'app_engine.context_store';
  const UPSERT = `INSERT INTO ${T} (app_key, email, param_name, param_val, created_by)
      SELECT :app_key, :email, v->>'param_name', v->>'param_val', :by FROM jsonb_array_elements(:vals::jsonb) v
      ON CONFLICT (app_key, email, param_name) DO UPDATE SET param_val = EXCLUDED.param_val, deleted_at = NULL, deleted_by = NULL,
        updated_at = now(), updated_by = EXCLUDED.created_by`;
  const base = (email) => ({ app_key: appKey, email: String(email).toLowerCase() });

  return {
    async get(email) {
      const rows = rowsOf(await query(`SELECT param_name, param_val FROM ${T} WHERE app_key = :app_key AND email = :email AND deleted_at IS NULL`, base(email)));
      return Object.fromEntries(rows.filter((r) => r.param_name).map((r) => [r.param_name, r.param_val]));
    },
    async setVals(email, vals) {
      if (!vals.length) return;
      await query(UPSERT, { ...base(email), by: base(email).email, vals: JSON.stringify(vals) });
    },
    // names: the keys to clear, or null for all. keepServerOwned leaves identity and session_iat alone (a browser clear_all).
    async clearVals(email, names, { keepServerOwned = true } = {}) {
      const keep = keepServerOwned ? [...SERVER_OWNED] : [];
      await query(`UPDATE ${T} SET deleted_at = now(), deleted_by = :email
          WHERE app_key = :app_key AND email = :email AND deleted_at IS NULL
            AND (:all::boolean OR param_name IN (SELECT jsonb_array_elements_text(:names::jsonb)))
            AND lower(param_name) NOT IN (SELECT jsonb_array_elements_text(:keep::jsonb))`,
      { ...base(email), all: names ? 'false' : 'true', names: JSON.stringify(names || []), keep: JSON.stringify(keep) });
    },
    // New session: clear every other value of the user, then write vals (identity + session_iat). One statement, disjoint rows.
    async startSession(email, vals) {
      await query(`WITH vals AS (SELECT v->>'param_name' AS n FROM jsonb_array_elements(:vals::jsonb) v),
          cleared AS (UPDATE ${T} SET deleted_at = now(), deleted_by = 'session-start'
            WHERE app_key = :app_key AND email = :email AND deleted_at IS NULL AND param_name NOT IN (SELECT n FROM vals))
        ${UPSERT}`, { ...base(email), by: 'session-start', vals: JSON.stringify(vals) });
    },
    async sessionIat(email) {
      const row = rowsOf(await query(`SELECT param_val FROM ${T} WHERE app_key = :app_key AND email = :email AND param_name = '${SESSION_IAT}' AND deleted_at IS NULL`, base(email)))[0];
      const n = Number(row?.param_val);
      return row?.param_val != null && Number.isFinite(n) ? n : null;
    }
  };
}

export function createAppContext(config, { store, getEmail, logoutUrl, accountId = () => undefined } = {}) {
  store ||= createContextStore({ appKey: config?.appKey });
  getEmail ||= (req) => req.appUser?.email || req.accessUser || null;
  const logoutTo = logoutUrl || config?.logoutUrl || config?.loginPath || '/';
  const seen = new Map();       // email -> last iat handled
  // Stored values per email, for hydrate. This process is the only writer for its app_key, so every write below drops the entry and the
  // next read reloads it; the TTL only bounds staleness if a row is ever changed by hand.
  const cache = new Map();      // email -> { vals, expires }
  const CACHE_MS = 300000;
  const gen = new Map();        // email -> write generation: a read that started before a write must not cache what it read
  const forget = (email) => { cache.delete(email); gen.set(email, (gen.get(email) || 0) + 1); };
  async function values(email) {
    const hit = cache.get(email);
    if (hit && hit.expires > Date.now()) return hit.vals;
    const g = gen.get(email) || 0;
    const vals = await store.get(email);
    if ((gen.get(email) || 0) === g) cache.set(email, { vals, expires: Date.now() + CACHE_MS });
    return vals;
  }

  // Hydrate params (task 910 follow-up): stored values fill in what the browser did not send, the browser's own values win for ordinary
  // keys (they are the page's current state), and the identity keys always come from the store, never from the request. session_iat is
  // bookkeeping and never reaches a template. If the store cannot be read, the browser's values (minus identity keys) are used alone.
  async function hydrateParams(req, browser = {}) {
    const clean = Object.fromEntries(Object.entries(browser || {}).filter(([k]) => !isServerOwnedKey(k)));
    const email = getEmail(req);
    if (!email) return clean;
    let stored;
    try { stored = await values(email); } catch (err) { console.error('[context] stored values unavailable for hydrate:', err.message); return clean; }
    const shared = {}; const owned = {};
    for (const [k, v] of Object.entries(stored)) {
      if (k === SESSION_IAT) continue;
      (isServerOwnedKey(k) ? owned : shared)[k] = v;
    }
    return { ...shared, ...clean, ...owned };
  }
  const inflight = new Map();   // email -> promise, so a page's parallel requests start one session, not five

  async function sessionStart(req, res, next) {
    const user = req.appUser; const iat = Number(req.accessToken?.iat);
    if (!user?.email || !Number.isFinite(iat) || (seen.get(user.email) ?? -Infinity) >= iat) return next();
    let p = inflight.get(user.email);
    if (!p) {
      p = (async () => {
        const known = seen.has(user.email) ? seen.get(user.email) : await store.sessionIat(user.email);
        if (known === null || iat > known) {
          await store.startSession(user.email, [...identityContextVals(user, accountId(req)), { param_name: SESSION_IAT, param_val: String(iat) }]);
          forget(user.email);
          console.log('[context] new session:', config?.appKey, user.email);
        }
        seen.set(user.email, Math.max(iat, known ?? -Infinity));
      })().finally(() => inflight.delete(user.email));
      inflight.set(user.email, p);
    }
    try { await p; } catch (err) { console.error('[context] session start failed (retried next request):', err.message); }
    return next();             // never blocks the app: a failed reset only means stale values until the next request retries it
  }

  async function actions(req, res) {
    const email = getEmail(req);
    const action = parseAction(req.body?.action);
    const name = String(action?.action || '').toLowerCase();
    if (!email) {
      if (name === 'logout') return res.json({ success: true, redirectUrl: logoutTo });
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (!action) return res.status(400).json({ success: false, message: 'Action payload required' });
    try {
      if (name === 'logout') {             // everything goes, identity and session_iat included; Access then ends the sign-in
        await store.clearVals(email, null, { keepServerOwned: false });
        forget(email);
        seen.delete(email);
        return res.json({ success: true, redirectUrl: logoutTo });
      }
      if (name === 'setvals') await store.setVals(email, withoutServerOwned(getSetVals(action, req.body?.value ?? '')));
      if (name === 'clearvals') {
        const raw = action.values || action.context_keys || [];
        const names = Array.isArray(raw) ? withoutServerOwned(raw.filter(isContextKey)) : [];
        if (action.clear_all) await store.clearVals(email, null);
        else if (names.length) await store.clearVals(email, names);
      }
      if (name === 'setvals' || name === 'clearvals') forget(email);   // after the write, so a read in between cannot re-cache old values
      if (name === 'redirect') {
        const url = action.redirectUrl || action.payload?.url;
        if (typeof url === 'string' && LOCAL_PATH.test(url)) return res.json({ success: true, redirectUrl: url });
      }
      return res.json({ success: true, updates: [] });
    } catch (err) {
      console.error('[api/actions]', name, err.message);
      return res.status(500).json({ success: false, message: 'Action execution failed' });
    }
  }

  return { store, sessionStart, actions, hydrateParams, values, mount(app) { app.post('/api/actions', actions); return app; } };
}
