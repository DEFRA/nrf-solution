# Reading/writing data in application code

- The Postgres connection pool is a Hapi plugin,
  `backend/src/common/helpers/postgres.js`, decorating `server.pg` and `request.pg` (a
  `pg-pool` instance). In route handlers, pass `request.pg` down as `db`.
- Query functions live under `backend/src/services/db/<domain>/`, one file per operation
  (e.g. `quotes/create-quote.js`, `quotes/get-quote.js`), exporting a `db<Verb><Noun>`
  function that takes `{ db, ...args }` and runs parameterized SQL via `db.query(sql, params)`.
  Follow this structure for new queries rather than inlining SQL in controllers.
- **Always parameterize** (`$1`, `$2`, ...) — never interpolate values into SQL strings.
- Shared row-mapping/select logic (e.g. `quotes/quote-row-mapper.js`) is factored out when a
  column set is reused across queries (list + get).
- Unit tests for `services/db/<domain>/` functions mock `db.query` directly
  (`vi.fn().mockResolvedValueOnce({ rows: [...] })`) and assert on the SQL text
  (`expect.stringContaining(...)`) and bound params — see `quotes/create-quote.test.js` for the
  pattern.
- API-level tests exercise a **real Postgres container** — no DB mocking. `setupTestServer()`
  (`test-utils/setup-test-server.js`) boots the real Hapi server via `createServer()`, wiring up
  the real `request.pg` pool against the running `postgres` compose service, so requests actually
  read/write `nrf_backend`. Use this to test DB-touching behaviour end-to-end (e.g. a PATCH that
  writes rows, then a GET that reads them back) rather than mocking the DB layer. See
  `api/quote/patch-controller.test.js` for the pattern — it posts/patches/gets through
  `server.inject` and asserts against rows read back from the database
  (`getAccessTokenRowsForReference`, `getEmailNotificationRowsForReference` in
  `test-utils/quote-request-helpers.js`).
- Where the change consumes node-postgres query results, check numeric coercion — `COUNT()` and bigint columns come back as strings, so `count + 1` concatenates instead of adds. A unit test that mocks the query result as a number will not catch this; flag it.

