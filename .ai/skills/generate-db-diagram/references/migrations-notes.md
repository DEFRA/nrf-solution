# Cross-referencing migrations

Use the owning repo's migrations to enrich the live schema with intent the columns don't convey, never as the source of structure.

- `backend/changelog/`: e.g. `quotes.reference` is `'NRL-'` plus a hashed, zero-padded id, defined in a raw `<sql>` block; changeset comments explain why a unique constraint or sequence offset exists. Changeset `2.9` changed the prefix from `NRF-` when the service was renamed from Nature Restoration *Fund* to *Levy*, so read the live column rather than the oldest changeset that mentions it.
- `impact-assessor/alembic/versions/`: e.g. why a partial index covers only one `version`, or why a table was replaced.

A Liquibase `<rollback>` block and Alembic's `downgrade()` hold the *inverse* of the change. Read the forward direction only.

`impact-assessor` also keeps a parallel Liquibase changelog (`impact-assessor/changelog/`) applied on the deployed platform, kept in step with Alembic by `impact-assessor/scripts/check_migration_parity.py`. The diagram is the same whichever ran.

Diagrams are generated artefacts: regenerate after schema-changing migrations rather than hand-editing. `backend/docs/quote-database-diagram.md` once drifted four changesets behind and became the source of a wrong data dictionary.
