# Tests

## Checklist

Re-check every changed test file against this list before committing. Each line is a rule from the sections below, where the detail and reasons are.

- [ ] Every new module that holds logic has its own `<name>.test.js`, including its failure paths. (Location)
- [ ] Mock only the boundary: MSW for HTTP, never an internal helper or session utility. (Mocking)
- [ ] No fixture, helper or large object defined inline; helpers go in `src/test-utils/`, data in `src/test-utils/fixtures/`. (Test readability)
- [ ] No domain test data (references, emails, ids, invalid inputs) typed in a second test file, even when no fixture holds it yet: add the fixture, then switch every copy. Status codes and route paths stay literals (see below). `check-fixture-literals.mjs` cannot catch this, so grep the test files for each new value. (Test readability)
- [ ] No literal that a fixture already holds, in inputs or expected values; switch existing copies to the import in the same change. Run `.ai/skills/tools/check-fixture-literals.mjs`. (Test readability, Constants vs literals)
- [ ] No local helper that another test file already defines; move it to `src/test-utils/` on the second copy. (Test readability)
- [ ] No `vi.mock` block (e.g. `aws-embedded-metrics`, Notify) that another test file already has; move it to `src/test-utils/` on the second copy, loaded with a dynamic `import()` inside the factory. (Test readability)
- [ ] Before copying a neighbouring test's setup, check `src/test-utils/` for a helper that builds it. (Test readability)
- [ ] 3+ tests differing only in data → `it.each`; a literal used 3+ times, including metric or event names, → a `const`. Count them before committing. (Test readability)
- [ ] Status codes and route paths asserted as literals, including on an existing line you edit (`statusCodes.found` → `302`); never import `routePath` or the code under test to build an expectation. (Constants vs literals)
- [ ] Any at-most-once or find-or-create operation has a parallel (`Promise.all`) test for every branch a second request can reach. (Concurrency)
- [ ] Acceptance tests read back through the API, not the database. Every test, including one that only checks a user gets in, asserts the visible outcome (heading, value, message), never just a `200`. (Acceptance tests)
- [ ] DOM queries by role, label or text, through `loadPage`; no `JSDOM` in a test. (Testing DOM / HTML)

## Types of test

- **Unit** - the lowest level, prefer this for edge cases, there should be many more of these than acceptance tests as they're faster and easier to debug.
- **Acceptance** - Acceptance tests should use the inputs and outputs that a user would generate and expect eg send a real request and parse the returned page DOM. See any page.test.js in nrf-frontend for an example. Or for a backend API, send a request and assert on the response.
- There are also **journey** tests but those are in a different repo (nrf-journey-tests) and should be reserved for very few 'happy path' cases, or functionality that's too complext to test using unit or acceptance tests.
  - Journey tests should not cover form validation errors - these are covered by the page's `page.test.js` in nrf-frontend.
  - Keep journey run time and duplication down. Always favour extending an existing scenario (add a step or two to one that already reaches the page) over creating a new one; only add a scenario when the behaviour can't sit in an existing flow. A data variant (a different seeded boundary, email or answer) that an existing scenario can take by swapping its seeding step goes into that scenario, not a new one. Use the seeding utilities (e.g. the quote and request to use seed scripts) to start a scenario as close as possible to the part of the journey under test, rather than re-running steps that other journey tests already cover.
  - Every journey test runs in every environment: locally, against PRs (the containerised stack) and against `test`. Each deviation is a place for failures to hide, so don't skip or toggle a scenario by environment with a tag unless it's genuinely unavoidable. Make the scenario set up the state it needs instead, e.g. setting a value through the admin and restoring it afterwards. A scenario that changes shared state other scenarios depend on runs on its own (cucumber's `setParallelCanAssign`) rather than being skipped.
  - Keep feature files short. A step that acts on a page (answers a question, submits a form) asserts in its step definition that the page is showing (e.g. waits for its heading) before acting, so the feature doesn't need a separate `Then I should see the "..." heading` step just before it. Likewise, assertions that always go together (arriving at a page, its heading and the signed-in user) belong in one step with a name that says the outcome, e.g. `I should be signed in and can enter my address`. Use a standalone heading step only where the heading is the outcome being checked.

## Location

- Every new source module that holds logic (a helper, a DB wrapper such as a transaction/lock helper) ships with its own `<name>.test.js`, even when a controller acceptance test exercises it indirectly. Its failure paths (rollback, release, rethrow) are rarely reached through the acceptance test.
- Unit tests for a given code file should be in the same directory as the file. For acceptance tests put the test file in the same folder as the page or the endpoint controller it's testing.

## Mocking

- minimise mocking: only mock at the boundary of the system under test (eg external HTTP calls, browser APIs). Do not mock internal helpers or session utilities in controller tests — let them run real and push mocking to the actual external boundary (HTTP via MSW, AWS SDKs, etc). When a controller test would require mocking an internal helper, that's a signal the test should be an acceptance test using a real server instead. Do not mock internal library functions like `retryAsyncOperation` — use fake timers (`vi.useFakeTimers()`) instead to test time-dependent behaviour without real delays
- for mocking responses from service calls out to other APIs, prefer Mock Service Worker rather than mocking fetch or HTTP clients like Wreck ([example](../../frontend/src/server/quote/check-your-answers/controller-post.test.js)). This applies to any test whose code path makes a backend call — not just form POSTs. If you're reaching for `vi.mock('.../services/...')`, stub the HTTP endpoint with MSW instead.
- an MSW handler or fixture for one of our own services answers with the body that service really sends, error responses included: read the service's route or its own tests before writing it (a FastAPI `HTTPException` puts its body under `detail`). A hand-made shape lets a parsing bug pass. Say where the shape comes from by naming the service and endpoint (`impact assessor POST /boundary-lpas`), not a file path.
- don't copy the mocking style of an existing neighbouring test if it predates these rules (e.g. mocks service modules or hand-rolls session setup) — follow the rules, not the legacy pattern
- no need to reset or clear mocks within test files as `mockReset` is set globally for vitest
- the test suite spins up a real redis container so tests **don't** have to mock functions that wrap it eg session cache

## Testing page forms

- When testing validation errors, use `submitForm` to POST invalid data, then pass the returned `cookie` directly to `loadPage` — `submitForm` already extracts the session cookie from `set-cookie` headers. Assert on `response.statusCode` (303) and `response.headers.location` before loading the redirected page.
- When testing that a previous selection is persisted, submit valid data with `submitForm` and pass the returned `cookie` to a subsequent `loadPage` call.

## Using a running server in tests

- When a test needs a running server instance, use `setupTestServer` from `src/test-utils/setup-test-server.js` — it handles `beforeAll`/`afterAll` lifecycle, shares a single server instance across tests in the file, and ensures Redis is ready. Call the returned getter to get the server: `const getServer = setupTestServer()`, then `getServer()` inside tests.

## Using sessions in tests

- When a test needs a stable session ID (e.g. for rate limiting or any behaviour keyed on session), use `withValidQuoteSession` to prime a real server-side session and obtain a cookie. Pass that cookie to all subsequent `server.inject` calls so Yar reuses the same session ID across requests. Never hand-roll session priming via a `/__test-setup-*` helper route or by mocking session reads — drive the real routes to build session state.

- To seed the request to use session on a `setupTestServer` server (e.g. to test both the seeded and the no-session paths in one file), use `seedRequestToUseSessionWith` from `src/test-utils/setup-seeded-request-to-use-server.js`. Don't register a hand-rolled `onPostHandler` in each test file. Call it once in `beforeAll` (the server only exists then), with a `let` the tests set, as `enter-address/page.test.js` does, and reset that `let` in `beforeEach` so a test that seeds data doesn't leak into a later no-session test. Calling it inside an `it` adds a handler to the shared server for every later test in the file.

- A seeded session is saved after each response, so a route guard on a test's first request reads what the previous response saved, not the seed you set in the `it`. Seed before the sign-in or quote-session calls that create the cookie, or the first request is redirected by the guard.
- To cover a multi-page AC (back links, change links, dropouts and the answer saved after them), chain the requests in one test: read the link's `href` from one page (`followBackLink` in `src/test-utils/follow-back-link.js`), request that `href` next, and assert the final page. Per-page link tests do not prove the chain.

## Session guards

- When a path is added to a session guard's path set, extend that guard helper's own unit test as well as the page test.

## Signed-in pages

- Tests for pages behind `requireAuth` must use `setupSignedInTestServer` from `src/test-utils/setup-signed-in-test-server.js`, which provides the server and a sign-in function. Don't hand-roll the Defra ID MSW handlers or dynamically import the server or sign-in helpers in the test. If a test needs extra handlers, extend the helper rather than copying its contents.

## Module-level singletons

- When a module exports a lazy singleton (e.g. a rate limiter, cache client, or DB connection initialised on first call), tests that mutate its config must reset it in `beforeAll`/`afterAll`. Verify a reset/teardown function exists and is called at the appropriate lifecycle hook — otherwise the stale singleton persists across test files and config mutations have no effect.

## Testing DOM / HTML

- DOM testing library is used for querying the DOM, prefer that to native querySelector as it enables finding elements by ARIA role or associated label so builds in accessibility checks, for free
- Never construct a `JSDOM` in a test (`new JSDOM(response.result)`) or parse `response.result` yourself. `loadPage` already returns a `document` you can query with Testing Library, so use it for every UI test. If a test needs something `loadPage` doesn't return, such as the session cookie for a second request, extend `loadPage` (as admin-frontend's `loadPageWithCookie` does) rather than dropping to raw JSDOM. When reviewing, flag any `JSDOM` import in a `*.test.js` file
- Query by role, label or text (`getByRole`, `getByLabelText`, `getByText`), not by CSS class. Do not use `querySelector('.govuk-...')` to find components such as warning text or inset text: match on their visible text instead. This includes climbing from a text match with `closest('.govuk-...')`: to read one summary list row's value, find its key by text and take the `<dd>` beside it through a shared helper in `src/test-utils/`, or assert the row's text (`'Boundary type draw'`).
- Component tests: `renderComponent` returns a cheerio object, which the DOM testing library can't query. Wrap its output (`new JSDOM($.html()).window.document.body`) and query it with `within(...)` rather than cheerio selectors like `:contains`
- Use `toBeInTheDocument()` (from `@testing-library/jest-dom`) rather than `toBeTruthy()` for DOM presence assertions — `getByTestId` etc. throw when absent, so `toBeTruthy()` is always true for present elements and adds no assertion value

## Test readability

- Test titles should be in readable English and avoid implementation details. A title must say what the assertions check: re-read it against the `expect` lines after any change to the value under test (a title saying "no controls" over an assertion of `data-map-controls` `zoom` is a finding).
- Do not define fixtures, helper functions, or large data objects inline in test files. Extract them to `src/test-utils/` (helpers) or `src/test-utils/fixtures/` (data). This keeps test files focused on assertions and makes fixtures reusable across tests.
- Re-use fixture data across test files rather than duplicating it — this makes it easier to maintain data contracts, especially without TypeScript. Before writing a literal test value (NRL reference, email, invalid-input value such as a malformed email, ID, etc.), check `src/test-utils/fixtures/` for it and import it rather than retyping it. If another test file already types the same domain value, that is the second copy: create the fixture and switch both files in this change, even though no fixture existed. `check-fixture-literals.mjs` only finds literals a fixture already holds, so grep the test files yourself for each domain value you add. Status codes and route paths are not covered; assert them as literals (see Constants vs literals). This includes a fixture added earlier in the same PR. When you add or find one, grep every test file for its literal values and switch those copies to the import in the same change; a fixture alongside a hand-typed copy is still duplication.
- Extract a `beforeEach` mock or setup block, or a `vi.mock` factory (e.g. mocking the Notify client or `aws-embedded-metrics`), into `src/test-utils/` as soon as a second test file needs it. A `vi.mock` factory is hoisted, so it must load the helper with `await import(...)` inside the factory; a static import binding fails with `Cannot access '__vi_import_N__' before initialization`. The "why" comment moves into the helper. Before copying a neighbouring test's setup, check `src/test-utils/` for an existing helper.
- Test a shared validation fragment's rules (formats, limits, wording) once, in the fragment's own test. A form that reuses the fragment (`emailField()`) tests only that the field is wired in: one failing value and one passing value, not the whole rule set again. When reviewing, flag a `form-validation.test.js` that repeats the cases of a shared fragment's test or of a sibling form's test.
- Test assertion blocks should begin with 'it' rather than 'test'
- Write parameterised tests up front to satisfy SonarQube. Two rules bite in CI if you don't:
  - **S5976** — when 3+ tests differ only in their input/expected values (same setup and assertions), use a single `it.each([...])` instead of separate `it(...)` blocks. Sonar fails the quality gate on the 3rd near-duplicate test.
  - **S1192** — a string literal repeated 3+ times (including in test data or expected values) must be extracted to a `const`. This also applies to non-test source.

## Config values in tests

- Do not assert on literal strings that are config defaults (e.g. a header name like `'x-cdp-request-id'`). Read the value from config instead, or mock config explicitly — otherwise the test passes even when config changes the value at runtime.
- Exception for unit tests of pure helpers: prefer asserting literal expected values (with config at its defaults) over mocking config — a mocked config only tests the mock.

## Concurrency

- Any operation that must happen at most once (token redemption, claiming a record) needs an acceptance test that fires several requests in parallel (`Promise.all`) against a real server and database, and asserts exactly one succeeds. Sequential "second attempt fails" tests do not catch races.
- A find-or-create that looks a row up by more than one key (e.g. by Defra ID, then by email, then inserts) needs a parallel test for each branch a second request can reach, not only the insert. Under `SELECT ... FOR UPDATE` the waiting request gets the row as the first one left it, so a branch that rejects "already claimed" rows can reject the same caller's own concurrent claim.
- Mock return values should contain only what the code under test reads. Don't copy driver artefacts into mocks (e.g. `{ '?column?': 1 }` for a `SELECT 1`) — use `[{}]`.

## Constants vs literals in expectations

- Don't take an *expected output* from the same constant the code under test reads — if the constant's value changes, code and test change together and the test still passes. Assert a literal when the value is a contract that outlives the code: something persisted (session values like the `whatWouldYouLikeToDo` journey), sent to another service, or shown to the user.
- Using a constant as *test input* (fixtures, setup) is fine either way: a stale literal input makes the test fail loudly, not pass falsely.
- These rules are about constants the code under test reads (config, route paths, option values), not fixtures. When an expected value is test input passed through the code unchanged (e.g. the mock Defra ID user's id and email, signed in with and expected in the payload sent to the backend), import it from the fixture as the Test readability section says. Retyping it as a literal only duplicates the fixture.
- **Never import `routePath` (or any route constant) into a test**, including for the page under test, its redirect targets, and lists of guarded paths. Declare the literal path once as a local `const` at the top of the test file (e.g. `const pagePath = '/request-to-use/defra-account-individual'`) so a wrong change to the route fails the test.
- In an acceptance test (`page.test.js`), never import the page's own `getViewModel` (or any code under test) to compute the expected heading, title or link. Assert the literal text the user sees; otherwise a wrong change to the view model passes silently.
- Assert literal HTTP status codes and route paths, not constants: `expect(response.statusCode).toBe(302)` and `expect(response.headers.location).toBe('/manage/start-page')`, not `statusCodes.found` or an imported `routePath`. A constant shared with the code under test lets a wrong change pass silently (false positive). Do not flag literal status codes or paths in test expectations in review.

## Dates and times in tests

- Don't hard-code an expected clock time that depends on the machine's timezone (e.g. `15:30` for `14:30Z` because of BST). The npm test scripts run with `TZ=UTC`, so a local-time filter renders the UTC time. Run the test via its npm script (with that `TZ`) before reporting it passing.

- To test that a session expires after a TTL, fake `Date` only (`vi.useFakeTimers({ toFake: ['Date'] })`) and advance it past the TTL; the catbox cache layer compares entries against `Date.now()`, so no real wait is needed. Assert the cache entry is gone (`sessionCache.get(id)` is `null`) rather than relying on the redirect alone, because a token expiring first can cause the same redirect. Cookie TTLs are not enforced by `server.inject`, so cover those with a config test.

## Test performance

- Favour fast tests over extending test timeouts. If a test is slow because it repeats an operation many times to reach a threshold (e.g. firing 60+ requests to trip a rate limit), lower that threshold in the test environment via config (e.g. `default: isTest ? 5 : 60`) rather than raising the test's timeout. Extending the timeout hides slowness and makes the suite drag; reducing the work keeps the test fast and still proves the behaviour.
- Generate throwaway keys or hashes in tests at the lowest work factor the library allows (e.g. openpgp `config: { s2kIterationCountByte: 0 }`), and generate them once per file (`beforeAll`) rather than per test unless a test needs fresh keys. Default work factors cost tens of milliseconds every time a key is created or unlocked.
- A test file that runs in sequence against shared container state (SFTP folders, a queue) sets the suite's wall time on its own. When it grows past a few seconds, give a group of its tests their own folders or resources in a separate file so the files run in parallel. Set fixed delays in test containers (e.g. `MOCK_VIRUS_RESULT_DELAY`) to 0 in `compose.test.yml`.

## Acceptance tests

- Verify what a request saved by sending a request that reads it back (e.g. `GET /quotes/<ref>`), not by querying the database directly. A read-back asserts the contract consumers depend on and exercises the row mapper, so the test survives a column rename and fails on a mapping bug; direct queries only prove a column was written. A GET costs a few milliseconds against the test database, so repeating it is not a reason to avoid it. Query the database directly only for what the API cannot show: the number of rows (e.g. exactly one user for an email), a column the API does not return, or that something was *not* changed in a table the response does not cover.
- Assert the observable outcome the change delivers, not just the status code. If a change pre-fills an input, assert the input's value; if it shows a message, assert the message. A `200` alone passes when the behaviour is broken.
- Every page should have a acceptance test file in the same folder, named page.test.js, and a accessibility test, named accessibility.test.js. A page that renders another page's template (e.g. a request to use page reusing a quote page's view) doesn't need its own accessibility test, as the original page's covers the template.
