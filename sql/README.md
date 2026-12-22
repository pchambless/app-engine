# app_engine SQL

The database half of the engine, generated from dev by `scripts/export-sql.sh`. Do not edit these files by hand: change the
engine on dev, re-export, commit, tag.

| File | What | When |
|---|---|---|
| `tables.sql` | schema, tables, identities, constraints | once, on a new database |
| `functions.sql` | every function (CREATE OR REPLACE), then the views | install, and every upgrade |
| `data.sql` | css bundles (by class) and the app contract (by object) | install, and every upgrade |

Not here: `f_scaffold_app` and the `apps -> agile` foreign key (dev only), and the rows of `apps` and `context_store`
(each database registers its own apps; the context store is runtime state).

## Install on a new database

Run as the role that will own `app_engine`, each file in one transaction:

```bash
psql -d <db> -X -v ON_ERROR_STOP=1 -1 -f sql/tables.sql
psql -d <db> -X -v ON_ERROR_STOP=1 -1 -f sql/functions.sql
psql -d <db> -X -v ON_ERROR_STOP=1 -1 -f sql/data.sql
```

## Upgrade

Check out the new tag, then run `functions.sql` and `data.sql` again. A tag that changes a table says so in its notes,
with the migration to run first.

## Did dev change?

`bash scripts/export-sql.sh --check` and `bash scripts/export-n8n.sh --check` exit 1 when dev no longer matches the repo.
