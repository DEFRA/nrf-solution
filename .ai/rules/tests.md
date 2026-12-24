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

- **Unit** - the lowest level, prefer this for edge cases, there should be many more of these than acceptance tests as they're faster and easier to debug.
- **Acceptance** - Acceptance tests should use the inputs and outputs that a user would generate and expect eg send a real request and parse the returned page DOM. See any page.test.js in nrf-frontend for an example. Or for a backend API, send a request and assert on the response.
- There are also **journey** tests but those are in a different repo (nrf-journey-tests) and should be reserved for very few 'happy path' cases, or functionality that's too complext to test using unit or acceptance tests.
  - Extend an existing scenario (a step, or a swapped seeding step for a data variant) rather than adding one, starting from the seed scripts as close to the page as possible; journey run time adds up. Validation errors belong in `page.test.js`.
  - Every scenario runs in every environment and against the real services; make it set up the state it needs instead of tagging it by environment or stub mode, and run one that changes shared state on its own (`setParallelCanAssign`). A step that acts on a page waits for its heading first, so features need no separate heading step.

## Location

- Every module that holds logic has its own `<name>.test.js` beside it, covering each exported function and failure path, including ones added to an existing module (a new branch, a session guard's new path). An acceptance test that reaches it indirectly rarely hits rollback, rethrow or error branches.
- Acceptance tests go beside the page or endpoint controller they exercise.

## Mocking

- Mock only at the system boundary: HTTP with MSW (not `vi.mock` of a service module, Wreck or `fetch`), AWS SDKs, browser APIs, and time with `vi.useFakeTimers()`. Internal helpers, session utilities and the Redis-backed cache run for real; a test that needs an internal mock should be an acceptance test. Follow this over a neighbouring test's legacy mocking.
- An MSW handler or fixture for one of our own services answers with the body that service really sends, error responses included: read the service's route or its own tests before writing it (a FastAPI `HTTPException` puts its body under `detail`). A hand-made shape lets a parsing bug pass. Say where the shape comes from by naming the service and endpoint (`impact assessor POST /boundary-lpas`), not a file path.
- Mock return values should contain only what the code under test reads. Don't copy driver artefacts into mocks (e.g. `{ '?column?': 1 }` for a `SELECT 1`) — use `[{}]`.

## Frontend test helpers

- A test that needs a running server uses `setupTestServer` from `src/test-utils/setup-test-server.js` (`const getServer = setupTestServer()`, then `getServer()` in tests), which shares one server per file and waits for Redis.
- Pages behind `requireAuth` use `setupSignedInTestServer` from `src/test-utils/setup-signed-in-test-server.js`; extend it rather than hand-rolling Defra ID MSW handlers.
- Test validation errors and saved answers with `submitForm`, assert its 303 and `location`, then pass its returned `cookie` to `loadPage`.
- A test that needs a stable session uses `withValidQuoteSession` and passes its cookie to every later request; never prime a session through a test-only route or a mocked session read.
- Seed the request to use session with `seedRequestToUseSessionWith` from `src/test-utils/setup-seeded-request-to-use-server.js`, called once in `beforeAll` with a `let` the tests set and reset in `beforeEach`; seed before the calls that create the cookie, because a route guard reads what the previous response saved.
- Cover a multi-page AC (back links, change links, dropouts) in one test that follows each link's `href` with `followBackLink` from `src/test-utils/follow-back-link.js` and asserts the final page.

## Module-level singletons

- A test that changes a lazy singleton's config (a rate limiter, cache client or DB connection) resets it through its teardown function in `beforeAll`/`afterAll`, or the stale instance leaks into other test files.

## Testing DOM / HTML

- Query with Testing Library by role, label or text through `loadPage`, never by CSS class or `closest('.govuk-…')`.
- Never construct a `JSDOM` in a test (`new JSDOM(response.result)`) or parse `response.result` yourself. `loadPage` already returns a `document` you can query with Testing Library, so use it for every UI test. If a test needs something `loadPage` doesn't return, such as the session cookie for a second request, extend `loadPage` (as admin-frontend's `loadPageWithCookie` does) rather than dropping to raw JSDOM.
- Client-side script tests use Testing Library too: query by role, label or text rather than raw `querySelector`, and click or type with `@testing-library/user-event`, not `fireEvent`, `element.click()` or `dispatchEvent`. If a repo doesn't have `user-event`, install it. Run the script over the page the server really renders, through `loadPage`, not elements built with `createElement`. Setting `// @vitest-environment jsdom` for these tests is fine.
- Component tests: wrap `renderComponent` output through a `src/test-utils/` helper (as `render-nunjucks-component.js` does) and query it with `within(...)`.
- Use `toBeInTheDocument()` (from `@testing-library/jest-dom`) rather than `toBeTruthy()` for DOM presence assertions — `getByTestId` etc. throw when absent, so `toBeTruthy()` is always true for present elements and adds no assertion value

## Test readability

- Titles are plain English that say what the assertions check, including `it.each` titles once the row values are filled in; re-read them when what's asserted changes.
- Fixtures go in `src/test-utils/fixtures/`, and helpers, shared setup and `vi.mock` factories in `src/test-utils/`, so test files hold only setup and assertions and data contracts stay in one place without types. A one-line closure over the file's own state can stay. `check-fixture-literals.mjs` reports values a fixture holds or another test file types, and helpers and `vi.mock` factories another test file has; grep yourself only for numbers and dates, which it can't see.
- A `vi.mock` factory is hoisted, so a shared one loads its helper with `await import(...)` inside the factory.
- 3+ tests that differ only in data are one `it.each`; a literal used 3+ times in a file is a `const`.
- Test a shared validation fragment's rules once, in its own test; a form that reuses it tests only that it's wired in, with one failing and one passing value.

## Concurrency

- Any operation that must happen at most once (token redemption, claiming a record) needs an acceptance test that fires several requests in parallel (`Promise.all`) against a real server and database, and asserts exactly one succeeds. Sequential "second attempt fails" tests do not catch races.
- A find-or-create that looks a row up by more than one key (e.g. by Defra ID, then by email, then inserts) needs a parallel test for each branch a second request can reach, not only the insert. Under `SELECT ... FOR UPDATE` the waiting request gets the row as the first one left it, so a branch that rejects "already claimed" rows can reject the same caller's own concurrent claim.

## Constants vs literals in expectations

- Don't build an expected value from what the code under test reads (route paths, option values, `statusCodes`, its own `getViewModel`): a wrong change then passes in both. Assert the literal (`toBe(302)`, `'/manage/start-page'`, a `const pagePath` at the top of the file), or a test fixture when another test file needs the same value.
- Values the environment sets (service URLs, header names) are read with `config.get` in tests, not retyped from their defaults; unit tests of pure helpers may assert literals with config at its defaults.
- Constants are fine as test input: a stale input fails loudly.

## Dates and times in tests

- Don't hard-code an expected clock time that depends on the machine's timezone: the npm test scripts run with `TZ=UTC`, so run the test through its script before reporting it passing.
- Test a session TTL by faking only `Date` (`vi.useFakeTimers({ toFake: ['Date'] })`), advancing past it and asserting the cache entry is gone (`sessionCache.get(id)` is `null`), because a token expiring first gives the same redirect; cover cookie TTLs with a config test, as `server.inject` doesn't enforce them.

## Test performance

- Favour fast tests over longer timeouts: when a test repeats work to reach a threshold (60 requests to trip a rate limit), lower the threshold in that test with `config.set` rather than raising its timeout.
- Generate throwaway keys or hashes in tests at the lowest work factor the library allows (e.g. openpgp `config: { s2kIterationCountByte: 0 }`), and generate them once per file (`beforeAll`) rather than per test unless a test needs fresh keys. Default work factors cost tens of milliseconds every time a key is created or unlocked.
- A test file that runs in sequence against shared container state (SFTP folders, a queue) sets the suite's wall time on its own. When it grows past a few seconds, give a group of its tests their own folders or resources in a separate file so the files run in parallel. Set fixed delays in test containers (e.g. `MOCK_VIRUS_RESULT_DELAY`) to 0 in `compose.test.yml`.

## Acceptance tests

- Check what a request saved by reading it back through the API (`GET /quotes/<ref>`), which tests the contract and row mapper; query the database only for what the API can't show (row counts, unreturned columns, unchanged tables).
- Assert the outcome the change delivers (the saved value, the message shown, the input's value) in every kind of test, journey and performance steps included. A status code alone passes when the behaviour is broken: a `200`, or a redirect the server also sends when it refuses the request.
- Every page should have a acceptance test file in the same folder, named page.test.js, and a accessibility test, named accessibility.test.js. A page that renders another page's template (e.g. a request to use page reusing a quote page's view) doesn't need its own accessibility test, as the original page's covers the template.
