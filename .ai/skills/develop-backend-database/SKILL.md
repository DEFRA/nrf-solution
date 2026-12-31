---
name: develop-backend-database
description: >
  Reading from or writing to the backend Postgres DB database (`nrf_backend`, schema `public`) —
  the quote domain: `users`, `organisations`, `quotes`, `quote_access_tokens`,
  `quote_levy_history`, `quote_edp_impacts`, `quote_email_notifications`. TRIGGER when writing SQL, adding or changing a
  Liquibase migration/changelog under backend/changelog/, adding a query or repository function
  under backend/src/services/db/, touching backend/src/common/helpers/postgres.js, or otherwise
  reading/writing schema, tables, columns, or rows in the backend database. Not for the
  impact-assessor database (`nrf_impact`, Alembic).
---

## Overview

The backend (`nrf-backend`) owns one Postgres database, `nrf_backend` (schema `public`,
image `postgis/postgis`). It holds the quote domain: users, organisations, quotes, and
their related access tokens, levy history, impact assessments, and email notifications.

- **Schema reference (ERD):** [backend/docs/quote-database-diagram.md](../../../backend/docs/quote-database-diagram.md) —
  the current tables, columns, keys, and relationships. Read this before writing any query
  or migration so you know the real shape of the data. If it looks stale after a migration,
  regenerate it with the `generate-db-diagram` skill.
- **Migrations:** [backend/changelog/](../../../backend/changelog/) — Liquibase XML changelogs,
  applied automatically on `tilt up`. `db.changelog.xml` is the master file; it `<include>`s one
  file per version (`db.changelog-N.M.xml`) in order. To change the schema, add a new
  `<changeSet id="..." author="...">` to the next version file (or a new one, included from the
  master) — never edit an already-applied changeSet. Give every `createTable`/`addColumn` a
  matching `<rollback>`. Prefer typed Liquibase elements (`createTable`, `addColumn`,
  `addForeignKeyConstraint`, etc.); drop to a raw `<sql>` block only for things Liquibase can't
  express (e.g. `CHECK` constraints, generated columns).

  **After applying a schema-changing migration, you must regenerate the ERD**
  (`backend/docs/quote-database-diagram.md`) using the `generate-db-diagram` skill, which reads
  the live `nrf_backend` database (required — the changelog alone is not a reliable source).
  The migration task is not complete until the diagram reflects the new schema.

  **When you add a column to `quotes`, decide whether a commitment certificate relies on it.** The
  `tr_quotes_committed` trigger stops the details a certificate was created with from changing, but
  only for the columns it names. If the certificate relies on the new column, add it to the trigger
  in the same migration. If not, such as one the service writes after the certificate, leave it out
  and add it to the unguarded columns in the diagram's notes. Either way, add it to the matching
  list in `backend/src/api/quote/committed-quote-rules.test.js`, which fails until you do. The notes
  also cover changing or dropping a guarded column, and how a migration can change a committed quote.

This is **not** the impact-assessor database (`nrf_impact`, schema `public`, Python /
Alembic) — that's a separate service and out of scope here.

## When to read more

- **Adding a `jsonb` column** (or a migration touching one): read [jsonb-check-constraints.md](references/jsonb-check-constraints.md). Every jsonb column needs a CHECK constraint describing its shape, in the same changeSet.
- **Adding or changing a query, repository function, or DB-touching test** under `backend/src/`: read [app-code.md](references/app-code.md) (pool, file layout, parameterisation, test patterns, numeric coercion).
- **Querying the local database directly:** see [local-postgres](../references/local-postgres.md).
