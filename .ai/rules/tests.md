# Tests

## Checklist

Re-check every changed test file against this list before committing. Each line is a rule from the sections below, where the detail and reasons are.

- [ ] Every module that holds logic has its own `<name>.test.js`, covering each exported function and failure path. (Location)
- [ ] Mock only the boundary: MSW for HTTP, never an internal helper or session utility. (Mocking)
- [ ] No value, helper, setup or `vi.mock` factory inline that `src/test-utils/` holds or another test file has; `check-fixture-literals.mjs` passes. (Test readability)
- [ ] 3+ data-only variants → `it.each`; a literal used 3+ times → a `const`. (Test readability)
- [ ] Expected values are literals or test fixtures, never constants the code under test reads (lint catches `routePath` and `statusCodes`). (Constants vs literals in expectations)
- [ ] Any at-most-once or find-or-create operation has a parallel (`Promise.all`) test for every branch a second request can reach. (Concurrency)
- [ ] Acceptance tests read back through the API, not the database, and every test asserts the outcome the change delivers, never a status code alone. (Acceptance tests)
- [ ] DOM tests query with Testing Library by role, label or text, and click or type with `user-event`; pages come through `loadPage`; no `querySelector` assertions or `new JSDOM` in a test. (Testing DOM / HTML)

## Types of test

- A test earns its place by failing when our code is wrong: don't test what the database, a library or the code's structure already guarantees, or repeat what another test asserts.
- **Unit**: the lowest level and the most numerous, as they're fast and easy to debug; prefer them for edge cases.
- **Acceptance**: the inputs and outputs a user would send and get (a real request, the returned page DOM or API response).
- **Journey** tests (in nrf-journey-tests) cover a few happy paths, or what's too complex for unit or acceptance tests.
  - Extend an existing scenario rather than adding one; each runs in every environment against real services, sets up its own state rather than being tagged, and waits for a page's heading before acting on it.

## Location

- Every module that holds logic has its own `<name>.test.js` beside it, covering each exported function and failure path, including ones added to an existing module (a new branch, a session guard's new path). An acceptance test that reaches it indirectly rarely hits rollback, rethrow or error branches.
- Acceptance tests go beside the page or endpoint controller they exercise. Each page has `page.test.js` and `accessibility.test.js` beside it (a page reusing another's template needs no accessibility test).

## Mocking

- Mock only at the system boundary: HTTP with MSW, never `vi.mock` of a service module (lint catches only Wreck and `fetch`), AWS SDKs, browser APIs, and time with `vi.useFakeTimers()`. Internal helpers, session utilities and the Redis-backed cache run for real; a test that needs an internal mock should be an acceptance test. Follow this over a neighbouring test's legacy mocking.
- An MSW handler or fixture for one of our own services answers with the body that service really sends, error responses included: read the service's route or its own tests before writing it (a FastAPI `HTTPException` puts its body under `detail`). A hand-made shape lets a parsing bug pass. Say where the shape comes from by naming the service and endpoint (`impact assessor POST /boundary-lpas`), not a file path.
- Change config with `config.set` and restore it; never stub `config.get` (lint).
- Mock return values should contain only what the code under test reads. Don't copy driver artefacts into mocks (e.g. `{ '?column?': 1 }` for a `SELECT 1`) — use `[{}]`.

## Frontend test helpers

- A test that needs a running server uses `setupTestServer` from `src/test-utils/setup-test-server.js` (`const getServer = setupTestServer()`, then `getServer()` in tests), which shares one server per file and waits for Redis.
- Pages behind `requireAuth` use `setupSignedInTestServer` from `src/test-utils/setup-signed-in-test-server.js`; extend it rather than hand-rolling Defra ID MSW handlers.
- Test validation errors and saved answers with `submitForm`, assert its 303 and `location`, then pass its returned `cookie` to `loadPage`.
- A test that needs a stable session uses `withValidQuoteSession` and passes its cookie to every later request; never prime a session through a test-only route or a mocked session read.
- Seed the request to use session with `seedRequestToUseSessionWith` from `src/test-utils/setup-seeded-request-to-use-server.js`, called once in `beforeAll` with a `let` the tests set and reset in `beforeEach`; seed before the calls that create the cookie, because a route guard reads what the previous response saved.
- Cover a multi-page AC (back links, change links, dropouts) in one test that follows each link's `href` with `followBackLink` from `src/test-utils/follow-back-link.js` and asserts the final page.

## Shared state

- Test files run in parallel against one database: give each its own records (its own user, reference or folder), not a fixed identity, and undo shared state in `afterEach`, not after the assertions, so one failure can't leak into other tests.
- A test that changes a lazy singleton's config (a rate limiter, cache client or DB connection) resets it through its teardown function in `beforeAll`/`afterAll`, or the stale instance leaks into other test files.

## Testing DOM / HTML

- Query with Testing Library by role, label or text through `loadPage`, never by CSS class or `closest('.govuk-…')`.
- Never construct a `JSDOM` in a test (`new JSDOM(response.result)`) or parse `response.result` yourself. `loadPage` already returns a `document` you can query with Testing Library, so use it for every UI test. If a test needs something `loadPage` doesn't return, such as the session cookie for a second request, extend `loadPage` (as admin-frontend's `loadPageWithCookie` does) rather than dropping to raw JSDOM.
- Client-side script tests use Testing Library too: query by role, label or text rather than raw `querySelector`, and click or type with `@testing-library/user-event`, not `fireEvent`, `element.click()` or `dispatchEvent`. If a repo doesn't have `user-event`, install it. Run the script over the page the server really renders, through `loadPage`, not elements built with `createElement`. Setting `// @vitest-environment jsdom` for these tests is fine.
- Component tests: render with the repo's component helper, which returns a jsdom `document`, and query it with `within(document.body)`.
- Use `toBeInTheDocument()` (from `@testing-library/jest-dom`) rather than `toBeTruthy()` for DOM presence assertions — `getByTestId` etc. throw when absent, so `toBeTruthy()` is always true for present elements and adds no assertion value

## Test readability

- Titles are plain English that say what the assertions check, including `it.each` titles once the row values are filled in; re-read them when what's asserted changes.
- Fixtures go in `src/test-utils/fixtures/`, and helpers, shared setup and `vi.mock` factories in `src/test-utils/`, so test files hold only setup and assertions and data contracts stay in one place without types. A one-line closure over the file's own state can stay. `check-fixture-literals.mjs` reports values a fixture holds or another test file types, and helpers and `vi.mock` factories another test file has; grep yourself for the numbers it skips (whole numbers under 600) and dates.
- A `vi.mock` factory is hoisted, so a shared one loads its helper with `await import(...)` inside the factory.
- 3+ tests that differ only in data are one `it.each`; a literal used 3+ times in a file is a `const`.
- Test a shared validation fragment's rules once, in its own test; a form that reuses it tests only that it's wired in, with one failing and one passing value.

## Concurrency

- Any operation that must happen at most once (token redemption, claiming a record) needs an acceptance test that fires several requests in parallel (`Promise.all`) against a real server and database, and asserts exactly one succeeds. Sequential "second attempt fails" tests do not catch races.
- A find-or-create by more than one key needs a parallel test for each branch a second request can reach, not only the insert.

## Constants vs literals in expectations

- Don't build an expected value from what the code under test reads (route paths, option values, `statusCodes`, its own `getViewModel`): a wrong change then passes in both. Assert the literal (`toBe(302)`, `'/manage/start-page'`, a `const pagePath` at the top of the file), or a test fixture when another test file needs the same value.
- Values the environment sets (service URLs, header names) are read with `config.get` in tests, not retyped from their defaults; unit tests of pure helpers may assert literals with config at its defaults.
- Constants are fine as test input: a stale input fails loudly.

## Dates and times in tests

- Don't hard-code an expected clock time that depends on the machine's timezone: the npm test scripts run with `TZ=UTC`, so run the test through its script before reporting it passing.
- Test a session TTL by faking only `Date` (`vi.useFakeTimers({ toFake: ['Date'] })`), advancing past it and asserting the cache entry is gone (`sessionCache.get(id)` is `null`), because a token expiring first gives the same redirect; cover cookie TTLs with a config test, as `server.inject` doesn't enforce them.

## Test performance

- Favour fast tests over longer timeouts: when a test repeats work to reach a threshold (60 requests to trip a rate limit), lower the threshold in that test with `config.set` rather than raising its timeout.
- Generate throwaway keys once per file at the library's lowest work factor.
- Split a slow file that runs in sequence against shared container state into files with their own resources, and set fixed test-container delays to 0.

## Acceptance tests

- Check what a request saved by reading it back through the API (`GET /quotes/<ref>`), which tests the contract and row mapper; query the database only for what the API can't show (row counts, unreturned columns, unchanged tables).
- Assert the outcome the change delivers (the saved value, the message shown, the input's value) in every kind of test, journey and performance steps included. A status code alone passes when the behaviour is broken: a `200`, or a redirect the server also sends when it refuses the request.
