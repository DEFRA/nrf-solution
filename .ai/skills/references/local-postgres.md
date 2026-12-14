# Local Postgres

Both application databases run in the one `postgres` service in `compose.yml` at the `nrf-solution` root. There is no separate container per database and nothing named `backend`.

| Database | Owner | Migrations | Applied by |
| --- | --- | --- | --- |
| `nrf_backend` | `backend/` | Liquibase, `backend/changelog/` | the `liquibase` service |
| `nrf_impact` | `impact-assessor/` | Alembic, `impact-assessor/alembic/versions/` | the `impact-assessor-migration` service |

There are no foreign keys between them. Both use schema `public`. Several files in the repo say `nrf_impact` uses a schema called `nrf_reference`; no migration creates one. Trust a query over prose. Extension schemas (`tiger`, `topology` in `nrf_backend`) are not ours.

User `postgres`, password `password`: local-dev only (committed in `compose.yml`). Real environments get secrets from CDP.

## Tools

- `.ai/skills/tools/db/ensure-up.sh`: checks postgres is healthy and both migration services exited 0, bringing up only `postgres liquibase impact-assessor-migration` if needed. If it fails, stop and tell the user. Never rebuild a schema by replaying migrations.
- `.ai/skills/tools/db/psql.sh <db> "<sql>"`: runs SQL in the container (`docker compose exec -T`), output pipe-separated with no headers.
- `node .ai/skills/tools/db/schema-dump.mjs <db> [--tables-only]`: tables, columns, primary keys, foreign keys, indexes and CHECK constraints as JSON, already excluding bookkeeping tables (`databasechangelog*`, `alembic_version`) and PostGIS internals.
