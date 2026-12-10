# Building the ERD

Assemble an `erDiagram` from the `schema-dump.mjs` JSON.

- One `TABLE { ... }` block per table, each column as `type name [PK|FK|UK] "comment"`.
- **Mermaid type tokens cannot contain spaces, commas or parentheses.** Normalise to one token and put the real type in the comment:
  - `character varying(255)` → `varchar`
  - `timestamp with time zone` → `timestamptz`
  - `double precision` → `double`
  - `numeric(12,2)` → `numeric`
  - `ARRAY` (e.g. `text[]`) → `text_array`
  - `USER-DEFINED` → the `udt` (`geometry`, `citext`)
  - keep `integer`, `uuid`, `text`, `jsonb`, `boolean` as they are
- Mark `PK` (primaryKeys), `FK` (foreignKeys) and `UK` (a single-column unique index).
- Add a short `"comment"` where the meaning isn't obvious from the name, and for generated (`generated`) or defaulted columns. Keep comments free of `"` and `|`, which break the parser.
- CHECK constraints are the only place some rules are written down, such as the permitted values of a status or type column. Put the permitted values in the column's comment (`"nullable, CHECK: Employee or Agent"`) and the constraint in the constraints section. Say whether NULL passes: a nullable column with a CHECK is still optional.
- Partial unique indexes are often the only statement of a business rule. Include them.
- One relationship line per FK, crow's foot, parent first: `PARENT ||--o{ CHILD : "label"`. Pick a natural label (`owns`, `produces`, `granted via`). Note a nullable FK or cascading delete (`onDelete`) in the comment rather than over-engineering the cardinality.
- Application-side defaults don't appear in `default`. `nrf_impact`'s UUID primary keys are generated in Python (`default=uuid4` in `impact-assessor/app/models/db.py`), so the database shows none. Say so in a column comment, because a raw `INSERT` that omits them fails.

**Where many tables share one shape, draw it once.** `nrf_impact` has nine reference-layer tables with identical columns (`id`, `version`, `geometry`, `name`, `attributes`, `created_at`). Draw one real table and list the others that match. Don't invent a placeholder entity.

Keep each diagram to domain tables.
