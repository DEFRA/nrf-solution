---
name: generate-db-diagram
description: Generate or update the Mermaid ERD for a Postgres database in this solution — the backend quote DB (`nrf_backend`) and/or the impact-assessor reference DB (`nrf_impact`). Each diagram is written into the repo that owns the schema. Sources the schema from the live Postgres instance, cross-checked against that repo's migrations. Re-run to refresh after schema-changing migrations.
allowed-tools: Bash, Read, Write, Glob
---

Produces a Mermaid ERD for each database and writes it **into the repo that owns the schema**, beside the migrations.

| Database | Owner repo | Output file |
| --- | --- | --- |
| `nrf_backend` | `backend/` | `backend/docs/quote-database-diagram.md` |
| `nrf_impact` | `impact-assessor/` | `impact-assessor/docs/database-diagram.md` |

If the user names one database, do only that one; otherwise both. The databases are independent, so each gets its own diagram.

The live database is the required source of truth. If it can't be brought up, stop; don't reconstruct from migrations.

## Steps

Per database:

1. Read [local-postgres](../references/local-postgres.md), then run `.ai/skills/tools/db/ensure-up.sh`.
2. Run `node .ai/skills/tools/db/schema-dump.mjs <DB>`. It already limits scope to application tables in `public`, excluding bookkeeping and PostGIS tables. If a table you don't recognise is in the output, find out what installed it before including it.
3. Cross-reference the owning repo's migrations only for intent (what a generated column or constraint means), never for structure. See [migrations-notes.md](references/migrations-notes.md).
4. Build the ERD following [erd-rules.md](references/erd-rules.md).
5. Write the file (below).
6. Verify (below).

## Output file

Each file contains:

1. An H1 title and one-line description.
2. A line stating the source (live `<DB>` Postgres), the schema, and today's date.
3. The `mermaid` fenced `erDiagram` block.
4. A short "Tables" section: each table with a one-line purpose.
5. Any indexes or constraints that carry a rule worth stating.

Overwrite an existing file, unless the user asks to keep history (then suffix the filename with the date). `backend/` and `impact-assessor/` are git submodules: the diagram is committed inside that submodule's repo, one PR per repo.

## Verify

- Re-read each written file.
- Every table named in a relationship line has a `{ }` block; no type token contains a space, comma or `(`; every `FK` column has a relationship line.
- Validate each Mermaid block with `mermaid.parse`, as AGENTS.md requires for every Mermaid diagram: GitHub fails the whole block silently.
- Report the paths written and, per database, the table and relationship counts.
