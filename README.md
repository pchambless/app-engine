# app-engine

Shared render/action engine (server + client) for htmx-driven CRUD apps, extracted from
wf-server. Consumed by dependent apps as a plain git dependency
(`"app-engine": "github:pchambless/app-engine#main"`) - no registry, no publish step.

## Status: render/action engine ported (Sprint 328, points 2-3 of Epic 303)

The DB half (`app_engine` Postgres schema, schema-parameterized `api_select_form`, the
`apps` registry, `tf_template_router`) shipped 2026-08-29 (task 329). This ports the JS
half: wf-server's `src/renderers/**` (17 files, 1851 lines) - the piece that was
deliberately held for a dedicated session because it isn't a pure copy. wf-server's own
files are untouched (Path A stays frozen); nothing consumes this package yet - that's the
next app (agile.whatsfresh.app or whatever gets scaffolded first).

Source of truth for scope and status: `agile.agile_cache`, Epic 303 / Sprint 328 (app id 58).

## What this holds

**Fully generic, ported byte-identical to wf-server's source** (verified by diff):
`normalizeHtml`, `buildHtmxDiv`, `buildSelectWidget`, `buildCrudButtons`, `hydrateSlots`,
and the client-side action engine bundle - `actionEngine`, `actionHandlers`, `formActions`,
`formHydration`, `gridActions`, `selectActions`, `reportActions`.

**Parameterized** (the real judgment work - wf-server's copies hardcode a schema name,
specific template names, and a login path; these take an `AppConfig` object instead, see
`src/config.js`):
- `renderPage.js` - now `createRenderPage(config)`, returns `{ renderPage, setRoutes }`
  bound to that config (each app gets its own route cache, no shared module state).
- `resolveLayout.js` - takes `(components, config)`.
- `wrapHtml/index.js` - takes `(title, body, config)`; `config.extraScripts` lets a
  consuming app inject app-specific client JS without touching engine source.

**Genericized rather than ported as-is** (wf-server's version hardcodes app-specific
behavior that doesn't belong in a shared engine):
- `workerPicker.js` - was hardcoded to field ids `f_workers`/`workers_display`. Now reads
  `data-target-field`/`data-display-target` off the `#worker_checkboxes` container instead,
  so it's a real reusable checkbox-multiselect widget, not WhatsFresh-specific.
- `popActions.js` - wf-server's copy has a "Best By Date auto-calc" block
  (`f_event_date`/`f_best_by_date`/`f_best_by_days`) that's pure WhatsFresh batch-domain
  logic. Removed here; a consuming app that needs it supplies it via `extraScripts`.

**Supporting utility**: `src/utils/n8nClient.js` - three of the ported files depend on it.
Same webhook-calling logic as wf-server's copy, minus the winston/file-rotation logging
dependency (a library shouldn't force log config onto every consumer) - plain `console`
output instead.

## Pointing an app at a different workflow suite

`callWorkflow()` calls n8n webhooks by fixed name (`server-query`, `app-hydrate-guide`, `app-page-structure`,
`app-engine-actions`). An n8n Postgres node holds one fixed credential, so an app whose data lives in a
different database needs its own copy of those workflows. Set `N8N_WORKFLOW_PREFIX` in that app's process
environment (for example `personal-`) and every call goes to `/webhook/<prefix><name>` instead. Unset or empty
changes nothing. Only letters, digits, `-` and `_` are accepted. The copies are generated, not hand-made: see
wf-server `scripts/n8n/make-personal-suite.sh` (task 594).

## Versions: SQL and workflows in this repo (task 1107)

The engine has three halves, and all three now live here, so one tag describes one engine:
- **JS** (`src/`): apps depend on `github:pchambless/app-engine#<tag>`.
- **SQL** (`sql/`): the `app_engine` schema, generated from dev by `scripts/export-sql.sh`. Install and upgrade steps are in `sql/README.md`.
- **n8n** (`n8n/`): the five engine workflows as exported from dev by `scripts/export-n8n.sh`. `scripts/make-suite.sh` turns them into a
  prefixed copy for another database (new names, paths, credentials and fixed ids; Slack alert removed when the target has no Slack).

Change the engine on dev, re-export, commit, tag. Both export scripts take `--check` to show whether dev has moved on since the last commit.

## Shared server routes (task 598)

Every app needs the same three POST endpoints and the same page-route loading. They live here, once:

```js
import express from 'express';
import { loadAppConfig, createRenderPage, loadRoutes, createApiRoutes } from 'app-engine';

const config = await loadAppConfig('myapp.example.com');          // app_engine.apps row
const { renderPage, setRoutes } = createRenderPage(config);
setRoutes(await loadRoutes(config));                              // <schema>.vw_pages: pages are data; a new page row needs a restart

const app = express();
app.use(express.json());                                          // the app owns body parsing
createApiRoutes(config, { getUser: (req) => 'paul' }).mount(app); // POST /api/hydrate, /api/dml, /api/report
app.get('{*path}', renderPage);                                   // Express 5 syntax; Express 4 uses '*'
```

- `createApiRoutes` returns plain `(req, res)` handlers (`hydrate`, `dml`, `report`) plus `mount(app)`, so it works with any Express version.
- Engine-owned keys (`schema`, `source`, and `user` on hydrate, so a template can use `:user`) are applied after the browser's context, so a client cannot redirect a request to another schema.
  Template names, modes, page and record ids are validated before anything reaches n8n; upstream errors come back as generic messages.
- `getUser(req)` stamps `created_by` / `updated_by`; the default is the verified `req.accessUser` set by `createAccessGuard`, else `system`. A raw
  Cloudflare email header is never trusted (it can be forged by anyone who reaches the origin directly).
- Tests: `node test/apiRoutes.test.mjs` (no network; fetch is stubbed).
- An app with its own extra routes (support-app's sign-off endpoints) keeps those in the app; only the three shared ones live here.

## Cloudflare Access guard (task 603)

Cloudflare Access only protects traffic that goes through Cloudflare; the origin's own address answers too. `createAccessGuard` verifies the signed
`Cf-Access-Jwt-Assertion` token on every request (RS256 signature against the team's keys, expiry, issuer, audience, email) and sets `req.accessUser`.

```js
import { createAccessGuard, accessUser, createApiRoutes } from 'app-engine';
const guard = createAccessGuard({ teamDomain: process.env.ACCESS_TEAM_DOMAIN, audience: process.env.ACCESS_AUD });
app.get('/health', (req, res) => res.send('ok'));   // anything that must stay open goes BEFORE the guard
app.use(guard);                                     // everything after needs a valid Access token
createApiRoutes(config, { getUser: accessUser }).mount(app);
```

`ACCESS_TEAM_DOMAIN` is the team's `<name>.cloudflareaccess.com`; `ACCESS_AUD` is the Application Audience tag on the Access application. An app should
refuse to start without both unless a deliberate development flag is set (see consulting-app). Tests: `node test/accessGuard.test.mjs`.

## App users check (task 909)

Access says who the person is; `createUserGuard` decides whether they may use this app, from the app's own `<schema>.users` table (an
app-contract table: `id`, `email` (unique, lower-case), `first_name`, `last_name`, `role`, `last_seen_at`, audit columns, `deleted_at`). No
passwords. Mount it right after the Access guard:

```js
app.use(createAccessGuard({ teamDomain: process.env.ACCESS_TEAM_DOMAIN, audience: process.env.ACCESS_AUD }));
app.use(createUserGuard(config));                   // config from loadAppConfig; config.schema names the users table
```

No live row: 403. Lookup failure: 503, not cached. Results are cached per email for a minute, so adding or removing a user takes effect
within a minute. On success `req.appUser` is `{ id, email, first_name, last_name, role }`; what a role may do is the app's business.
`last_seen_at` is stamped at most once an hour. Tests: `node test/userGuard.test.mjs`.

## Context store, session start and log-out (task 910)

`createAppContext(config)` gives an app a server-side context store in `app_engine.context_store` in its own database (through its
`server-query` workflow), keyed by `(app_key, verified email, param_name)`. The email is always `req.appUser.email`, never anything the
browser sends. Mount it after the users check:

```js
const ctx = createAppContext(config);   // config.appKey, config.logoutUrl from app_engine.apps
app.use(ctx.sessionStart);
ctx.mount(app);                         // POST /api/actions: setvals, clearvals, logout, redirect
```

- **Session start.** Access has no login event in the app, so the engine watches the token's `iat` (exposed as `req.accessToken`). The
  last one seen per user is kept in the reserved key `session_iat` and cached in memory. A newer `iat` means a new sign-in: every value
  of that user for the app is cleared and the identity values are written (`userEmail`, `userID`, `firstName`, `lastName`, `role_id` =
  the app role, `account_id` where the app has one). A failure is logged and retried on the next request; it never blocks the request.
- **Server-owned keys.** The identity keys and `session_iat` are dropped from any setvals/clearvals the browser sends.
- **Log-out.** With `apps.data.logoutUrl` set (`/cdn-cgi/access/logout`), the app bar sends one `logout` action: every value of the user
  is cleared and the browser is sent to `logoutUrl`. The action is keyed to `logout_click`, so the app's appbar template needs a log-out control
  carrying `data-trigger="logout_click"`; other clicks on the bar do nothing. Without it, the old clearvals + redirect to `loginPath` pair stays.
- setVals with a `refresh` list is still handled only in the browser; setVals without one and clearVals now reach the server, and
  clearVals also clears the browser's `window.contextStore`.

- **Hydrate.** `createApiRoutes(config, { context: ctx })` passes the stored values into `/api/hydrate` and `/api/report` params
  (an app with its own hydrate calls `ctx.hydrateParams(req, params)`). The browser's values win for ordinary keys, since they are the
  page's current state. Stored values fill in what it didn't send. Identity keys only ever come from the store, so a template can trust
  `:userEmail`, `:userID`, `:firstName`, `:lastName` and `:role_id`. `session_iat` never reaches a template. Values are cached per user and
  dropped on every write. If the store can't be read, hydrate goes ahead with the browser's values minus the identity keys.

wf-server's `whatsfresh.context_store` is separate and untouched. Tests: `node test/contextStore.test.mjs`.

## What this does NOT hold (yet, or ever)

- **`batchMapRoutes.js`** - was in an earlier draft of this scope. It's pure WhatsFresh
  batch-mapping business logic (calls the `dml-batch-map` n8n workflow). Never belonged here.
- **`hydrateRoutes`/`actionRoutes`/`dmlRoutes`/`apiRoutes`** - deliberately deferred, not
  dropped. They call n8n webhooks by fixed name (`hydrate-guide`, `dml`, `setvals`,
  `clearvals`, `page-structure`) and inline raw SQL against
  `studio.page_components`/`studio.html_templates`. Whether the next app reuses those exact
  webhook names or gets schema-parameterized equivalents (mirroring what happened to
  `api_select_form` on the DB side) is a real open question, best answered once a second app
  actually exists to prove it against - not guessed at here.
- Anything whatsfresh-schema-specific (`c_getval`, `context_store`) - the engine takes
  schema/context configuration as input, it doesn't assume a particular app's schema.
- wf-server's own app-specific chrome (login flow, appbar branding, theme CSS) - supplied
  by a consuming app via `AppConfig`.

## Config contract

See `src/config.js` for the full `AppConfig` typedef. It's the JS-side mirror of what an
`app_engine.apps` row describes - whether these values should eventually live in
`app_engine.apps.data` (jsonb) instead of being assembled in a consuming app's own code is
an open follow-up, not decided (no second app yet to know what's actually needed).
