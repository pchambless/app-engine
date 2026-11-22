// App users check (task 909): runs AFTER createAccessGuard. Access proves who the person is (a verified email); this decides whether that
// person may use THIS app, from the app's own <schema>.users table (app contract: id, email, first_name, last_name, role, last_seen_at,
// created_*/updated_*/deleted_at). No passwords live in that table; a soft-deleted row means no access.
//
//   app.use(createAccessGuard({ ... }));
//   app.use(createUserGuard(config));     // config from loadAppConfig: config.schema names the users table
//
// On success req.appUser = { id, email, first_name, last_name, role }. A verified email with no live row gets 403. If the lookup itself
// fails (n8n or the database down) the request gets 503 and nothing is cached, so a blip never locks a real user out for longer than it lasts.
//
// Results (found and not found) are cached per email for ttlMs (default 60 s): a click is not a database round trip, and a stranger
// hammering the app costs one lookup a minute. Adding or removing a user therefore takes effect within a minute.
// last_seen_at is stamped on a fresh lookup, at most once an hour per user (the UPDATE's own WHERE does the throttling).
import { callWorkflow } from './utils/n8nClient.js';

const IDENT = /^[a-z_][a-z0-9_]*$/;

function defaultLookup(schema) {
  return async (email) => {
    const rows = await callWorkflow('server-query', {
      query: `SELECT id, email, first_name, last_name, role FROM ${schema}.users WHERE email = :email AND deleted_at IS NULL LIMIT 1`,
      params: { email },
      source: 'server'
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return row && row.id ? row : null;
  };
}

function defaultTouch(schema) {
  return (id) => callWorkflow('server-query', {
    query: `UPDATE ${schema}.users SET last_seen_at = now() WHERE id = :id AND (last_seen_at IS NULL OR last_seen_at < now() - interval '1 hour')`,
    params: { id },
    source: 'server'
  });
}

export function createUserGuard(config, { lookup, touch, now = () => Date.now(), ttlMs = 60000 } = {}) {
  const schema = config?.schema;
  if (!lookup || !touch) {
    if (!schema || !IDENT.test(schema)) throw new Error(`createUserGuard needs config.schema as a plain identifier (got ${JSON.stringify(schema)})`);
  }
  lookup ||= defaultLookup(schema);
  touch ||= defaultTouch(schema);
  const cache = new Map();

  async function find(email) {
    const hit = cache.get(email);
    if (hit && hit.expires > now()) return hit.user;
    const row = await lookup(email);                    // throws on infrastructure failure: not cached
    const user = row ? { id: row.id, email: String(row.email).toLowerCase(), first_name: row.first_name ?? null, last_name: row.last_name ?? null, role: row.role ?? null } : null;
    cache.set(email, { user, expires: now() + ttlMs });
    if (user) Promise.resolve().then(() => touch(user.id)).catch((err) => console.warn('[user-guard] last_seen_at not stamped:', err.message));
    return user;
  }

  async function guard(req, res, next) {
    const email = req.accessUser;
    if (!email) {                                       // mounted without the Access guard in front: refuse rather than guess
      console.warn('[user-guard] refused: no verified email (is createAccessGuard mounted first?)');
      return res.status(401).type('text').send('Unauthorized');
    }
    let user;
    try {
      user = await find(email);
    } catch (err) {
      console.error('[user-guard] lookup failed:', err.message);
      return res.status(503).type('text').send('Sign-in check is unavailable right now. Please try again in a minute.');
    }
    if (!user) {
      console.warn('[user-guard] refused: not a user of this app:', email);
      return res.status(403).type('text').send(`You are signed in as ${email}, but that account does not have access to this app.`);
    }
    req.appUser = user;
    return next();
  }
  guard.clearCache = () => cache.clear();
  return guard;
}
