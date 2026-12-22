# Javascript coding guidelines

## Checklist

Re-check every changed file against this list before committing. Each line is a rule from the sections below, where the detail and reasons are.

- [ ] No function over ~20 lines without a named helper; controllers only orchestrate. (Functions)
- [ ] Two or more params → one object param, including a new function with just two (`fn(request, quote)` → `fn({ request, quote })`); update every caller and test. (Functions)
- [ ] JSDoc on every function taking a structured param, describing what callers really pass, including test helpers and one-line arrow functions. (Functions)
- [ ] No `{object}` in `@param`, `@returns` or `@property`, except a params container whose fields are documented as `params.x`; reuse or add a `@typedef`. Enforced by the `local/no-object-jsdoc-type` lint rule. (Functions)
- [ ] Every returned property is typed as optional when its source is optional, or the function guarantees it. (Functions)
- [ ] Functional patterns, not classes, unless there's a strong reason. (Functional / classes)
- [ ] No comment that restates the code, names a Jira ticket or a file path. (Comments)
- [ ] `logger.error(error, message)` and `logger.info({ context }, message)`, in that order. Every detail needed to diagnose, such as an id or type, is in the message text; the context holds only ECS fields (`event.action`), because CDP drops any other. (Logging)
- [ ] Prod-only behaviour branches on `config.get('cdpEnvironment')`, never `NODE_ENV`. (Config)
- [ ] Outbound HTTP only through a service module, with the tracing header and a config base URL. (Services pattern)
- [ ] A migration updates the DB diagram, and every list of the table's columns (inserts, selects, mappers, comparators, schemas, OpenAPI, fixtures). (Database changes)
- [ ] An update that replaces a column also clears the stored values worked out from it, or writes their recomputed values, in the same `UPDATE`. (Database changes)
- [ ] SQL values are `$n` parameters, never interpolated. (SQL injection)
- [ ] Every POST has a Joi payload schema; free text is sanitised; limits match the column. (Security, Validation)
- [ ] Before writing a Joi chain, limit constant or allowlist, grep `node_modules/@defra/nrf-library/src` for the rules, the number or the values; if it is there, import it, and bump the library when the newest released tag already has it. A Joi fragment that exists in `nrf-library` or a sibling schema is reused, not rewritten. A payload schema, allowlist or limit that two repos both need (one sends it, one validates it) is exported from `nrf-library` in the same change, never copied. (Validation)
- [ ] `statusCodes.<name>` in source, never a literal number. (HTTP status codes)
- [ ] Page paths come from the target's `route-path.js`, never hard-coded or from `routes.js`. (Route paths)
- [ ] Every redirect from a POST has `.code(statusCodes.redirectAfterPost)`. (PRG)
- [ ] `routes.js` holds no handler or helper bodies. (Keep routes.js skinny)
- [ ] Session reads use optional chaining. (Session)
- [ ] Dates shown to users are formatted with `formatDate` or `formatDateTime` from `nrf-library`, never a new formatter. (Dates)

## Functions

- Use short, single-purpose functions. Any over 75 lines will be failed by SonarQube, but aim to make them shorter. When a handler or function grows beyond ~20 lines, look for a named helper to extract — especially for logic that can be tested independently (rate limiting, cache reads, transformations). Keep controllers thin: they should orchestrate calls to helpers, not contain the logic themselves.
- When the same non-trivial block of logic (not a one-liner) is duplicated across 3 or more modules, extract it into a shared helper rather than copying it again — same principle as the Joi fragment reuse rule in the Validation section. For the quote journey, shared helpers go in `src/server/quote/helpers/<name>/index.js` per the convention below.
- If there are multiple function params, use an object param instead
- For functions that accept params that include structured objects, add JSDoc annotations for the entire signature (all params, not just the structured ones) — this applies to all functions, including module-private helpers, test helpers in `src/test-utils/` and one-line arrow functions, not just exported ones. Functions where every param is a primitive don't need JSDoc as the types can be inferred. The JSDoc type must be what callers actually pass: if a function destructures `({ path, query })` from a hapi request and is called with the whole `request`, document `@param {import('@hapi/hapi').Request} request`, not an ad-hoc `{ path, query }` shape. Match sibling functions that take the same thing.
- Keep each JSDoc block directly above the function it documents. When adding a helper next to an existing function, put the helper and its JSDoc above the function's JSDoc, not between it and the function: two blocks in a row leave the first describing nothing. When reviewing, flag two JSDoc blocks with no code between them, unless the first holds only a `@typedef`.
- For any JSDoc on functions or constants you write or touch, check whether a fragment (e.g. a shared param shape, a return shape) or the whole signature could be extracted as a reusable JSDoc `@typedef` within the same repo, and reuse an existing typedef before writing a new inline one. Don't share typedefs across repos (e.g. via `nrf-library`) for now. When reviewing, flag identical or near-identical inline JSDoc shapes repeated across functions. In the backend, type a database param as `import('<path>/common/helpers/postgres.js').Db`, not `{ query: Function }`, even though older files still write the shape out.
- Never use `object` as a JSDoc type unless unavoidable; list every field (`{ reference: string, levy: LevyCalculation }`) so callers get type inference. When the shape is a structured object that several functions pass around, define it once as a `@typedef` with a `@property` per field and reference that instead (e.g. `import('./nrf-impact-assessor.js').LevyCalculation`). When reviewing, flag `object` params or returns whose fields can be worked out from where the value is produced.
- When a change alters what a function returns or accepts (e.g. it no longer returns `null`), update its JSDoc `@returns`/`@param` and description in the same change; a stale type or "or null when..." sentence misleads callers. Do the same for a change of behaviour (e.g. a case that used to throw now succeeds): grep the repo for the old behaviour's wording and error (`500`, the old message, "different Defra ID") and update every OpenAPI block, doc page and test, including tests of callers in other directories that exercised the old path.
- The `@returns` type must match what the function produces on every path, not just the happy one. When a returned property comes from an optional input (`organisation?.organisationId`, `quote?.planningType`), either type it as possibly undefined (`defraId?: string`, `string | undefined`) or make the function guarantee it (validate, throw or return early). When reviewing, check each returned property against whether its source is optional in the param type.
- All functions should be named, not anonymous, to improve readability in stack traces. An arrow function assigned to a `const` or named export (`export const getQuote = async ({ db }) => { ... }`) counts as named. Avoid anonymous default exports and non-trivial inline callbacks (extract those to a named function); short one-liners like `.map((x) => x.id)` are fine
- Prefer named exports (`export const`, `export function`) over default exports. Default exports are acceptable for page-level single-purpose files where the file name already conveys the identity (e.g. `get-view-model.js`, `form-validation.js`) — but always name the function even then: `export default function getViewModel() { ... }` not `export default function () { ... }`

## Comments

- Be very frugal with comments. Default to none. Add one only to explain the *why* (a constraint, a workaround, an ordering requirement), and only when the code and its names don't already make that clear. Keep it concise, ideally one line.
- Don't add comments that explain what the change does or restate what the code already makes clear (e.g. "returns a machine-readable code, not display text" above a function that obviously returns a code).
- Never mention a Jira ticket number (e.g. `NRF2-1256`) in a code comment — it's harder to follow than the information itself and goes out of date. Put the rationale inline in the comment instead, concisely
- Don't reference file paths in comments (e.g. "see frontend/src/server/common/constants/foo.js") — paths move and rot, and the comment goes stale silently. Refer to the module/concept by name instead, or let imports do the pointing.

## Functional / classes

- Favour functional patterns over classes in all JavaScript (server and client): write plain functions, closures and object literals, and pass state in as params. Use a class only where there's a strong reason, such as extending a built-in (`Error`) or a library that requires one, and say why in a one-line comment. When reviewing, flag a new `class` with no such reason

## Native methods

- Prefer built-in native methods over manual or library reimplementations when one exists. For example use `Object.hasOwn(obj, key)` over `Object.prototype.hasOwnProperty.call(...)`, `structuredClone(x)` over `JSON.parse(JSON.stringify(x))`, and `array.at(-1)` over `array[array.length - 1]`. Native methods are clearer, faster, and less error-prone.
- Don't add an npm dependency for what a few lines of native code can do (e.g. escaping the five HTML special characters with `replaceAll`, rather than adding `lodash` for `escape`). Every dependency widens the surface for npm vulnerabilities, and in `nrf-library` it is installed by every consuming repo. When reviewing, flag a new entry in `dependencies` and ask whether native code would do.
- Never name an import, variable, or function the same as a native built-in, as it shadows the native one and is flagged by SonarQube rule S2424 ("Remove this override of ..."). Common offenders: `escape`/`unescape`, `name`, `event`, `top`, `status`, `length`, `closed`. Alias such imports to a clearer name instead — e.g. `import { escape as escapeQueryValue } from 'node:querystring'` rather than `import { escape } from 'node:querystring'`.

## Dates

- Format any date shown to a user with `formatDate` (`1 September 2026`) or `formatDateTime` (`8 September 2026 at 08:35`, or `8 Sep 2026 at 08:35` with `{ shortMonth: true }`) from `nrf-library`, in every repo and in both Nunjucks filters and view models. Both read the process's local time, so convert a UTC timestamp to the UK day or time first. Don't write another formatter or reach for `toLocaleDateString` or `Intl.DateTimeFormat` to display a date. If the format you need isn't covered, extend the library helper rather than adding a local one. When reviewing, flag a hand-rolled month or weekday list, or a date formatted with a native locale API.

## Server-side code

### Config

- If an env var varies between environments, read it via config rather than hard-coding it
- Set non-secret env vars in `compose.yml` (committed)
- Set secret env vars in the nrf-solution `compose.override.yml` (git-ignored) locally, and in the CDP portal for deployed services — never commit them
- When you add a new `env:` key to `config.js`, note in the PR that it needs wiring into `compose.yml` (non-secret) or `compose.override.yml` (secret), plus any deployment config. For a secret, also add the var name — but not its value — to `compose.override.template.yml`, which is committed as a record of the secrets needed to run the apps locally
- To make behaviour differ between deployed environments (eg only in prod), branch on `config.get('cdpEnvironment')` (`local`, `dev`, `test`, `perf-test`, `ext-test`, `prod`, …), never on `NODE_ENV`. Every CDP environment runs with `NODE_ENV=production`, so `NODE_ENV` cannot tell prod from test. For an example in code, see `isProd` in admin-frontend `src/server/routes/quote/get-quote.js`; for a config value that must be set in prod only, see the `naturalEnglandOperationsEmailAddress` format check in backend `src/config.js`
- Read config inside functions, not at module scope — module-level reads are cached on first import, so the value is frozen for the lifetime of the process. This makes it impossible to test different config values without `vi.resetModules()` and dynamic imports, which adds significant test complexity

### Observability

#### Tracing

- For any inter-service call or message, include the tracing header (example in `src/server/common/services/nrf-backend.js`)

#### Logging

- call `logger.error(error, message)` — always pass the error instance as the first param, message string second. Never call `logger.error(error)` with one argument (the message is lost) or `logger.error('string', {...})` with a string first (the error object is dropped from structured logs)
- call `logger.info({ ...context }, message)` (and `logger.warn` when there is no error instance) — always pass a context object as the first param, never a plain string; put relevant identifiers (eg IDs, types, template names) in the message text, not in the context object (see the ECS rule below)
- prefer using createLogger in modules rather than passing the request.logger in as a function parameter
- CDP drops any log field outside its supported ECS schema ([field list](https://github.com/DEFRA/cdp-documentation/blob/main/how-to/logging.md)), so a custom context field such as `{ sscl: { filename } }` never reaches OpenSearch. Put anything needed to diagnose a problem in the message text (e.g. `` `SSCL file ${filename} (${size} bytes) received` ``), and use supported ECS fields such as `event.action`, `event.outcome` and `event.reason` for values to filter on. This includes row ids and type names: `logger.info({ id, accessType }, 'Access added')` is a finding; write `` logger.info({ event: { action: 'access-added' } }, `Access ${id} (${accessType}) added`) ``. When reviewing, flag a log whose only useful detail is in a non-ECS field

### Services pattern

The `src/services/` (backend) and `src/server/common/services/` (frontend) folders are for code that interacts with **external systems** — databases, HTTP APIs, message brokers (SNS/SQS), email providers (Notify), etc. Pure utility functions (crypto helpers, formatters, validators) belong in `src/common/helpers/` instead.

- Where you need to interact with other services eg APIs, wrap the code in a service (see examples in `src/common/services`
- If a service interaction is not blocking the user experience, consider adding a retry mechanism
- Base paths for other services should come from config as a separate env var (eg avoid getImpactAssessorUrl)

#### Backend-to-backend HTTP calls

All backend HTTP calls **must** go through a service module — never call `@hapi/wreck` (or any HTTP client) directly from a controller or route handler.

- Create a service module under `src/server/common/services/` (e.g. `src/server/common/services/nrf-backend.js`)
- The service must wrap `@hapi/wreck` and must inject the tracing header on every outbound request (see the Tracing section above)
- The canonical example to follow is `nrf-frontend/src/server/common/services/nrf-backend.js` — replicate this pattern for any new service in any frontend app, including `admin-frontend`
- The base URL for the target service must come from config (a dedicated env var), not be hard-coded or constructed dynamically in the caller
- This applies to every service call, not just calls to the backend: a frontend call to the impact assessor is wrapped in Wreck too, and a failure is logged with `logger.error(error, message)` then thrown. When the user must see a specific error page whatever the upstream status (Wreck reports a connection failure as a 502, and an upstream 404 or 422 would render the wrong page), throw `Boom.internal(message, error)` rather than rethrowing the Wreck error. Use `fetch` only where the raw `Response` must be streamed straight back to the browser (e.g. the map tile proxy); `fetch` does not throw on a non-2xx status, which makes it easy to log a string instead of an error

### Database changes

- A Liquibase changeset that adds, drops or alters a column or table must update the database diagram (`backend/docs/quote-database-diagram.md`) in the same PR: the ERD, its nullability annotations (`NOT NULL` columns carry no "nullable" note) and the Notes section. Run the `generate-db-diagram` skill or edit by hand, then re-read the diagram's prose for statements the migration has made untrue
- After adding or changing a column, grep for the name of a sibling column and update every place that enumerates the table's columns: insert and select lists, row mappers, change-detection comparators (e.g. `hasEdpChanged`), validation schemas, OpenAPI blocks and fixtures. A column that is stored but not compared or returned is a finding unless the omission is deliberate and commented
- When an update replaces a column that other stored values were worked out from (e.g. `quotes.boundary_geodata`, from which `quotes.lpas` is looked up), clear those values in the same `UPDATE`, or recompute them first and write them in that `UPDATE`, and test it with a row that already holds the old derived value

### Security

- Don't expose any secrets or API keys; they should come from env vars which are exposed to the app via the config.js file
- validate / sanitize user inputs
- Every POST route that accepts a request body must have a `options.validate.payload` Joi schema — especially unauthenticated ones. Without it, raw user-supplied values can be used for dynamic dispatch or passed directly to loggers/services. This includes a Continue-only form with no fields (its only input is the CSRF token, which is stripped before validation): use `joi.object({})` so unexpected fields are rejected
- Never look up a request-derived key (query, param, payload) in a plain object literal: inherited names such as `constructor`, `toString` and `__proto__` resolve to functions or objects, so a `?? fallback` never runs. Use a `Map` (`map.get(key) ?? fallback`) or `Object.hasOwn(obj, key)`, and test the lookup with `constructor` and `__proto__` as inputs. When reviewing, flag `obj[request.query.x]` and `obj[request.params.x]`
- Nunjucks `autoescape: true` HTML-encodes output but does NOT prevent JS injection inside `<script>` blocks — any `{{ variable }}` rendered inside a JS string literal must either be validated against a strict allowlist (e.g. `/^GTM-[A-Z0-9]+$/`) or use the `| dump` filter to JSON-encode it safely
- Don't let an endpoint tell a caller whether a record exists unless they've proved they own it. For example, a redeem endpoint that answers `not_found` for an unknown reference but `invalid` for a real reference with a wrong token lets anyone probe which references exist. Return the same response for both cases unless the caller needs the distinction, and if so say why in the route's OpenAPI description. When reviewing, compare with sibling endpoints: if one returns an identical response whatever went wrong (like `resend-known`), a sibling that distinguishes the cases is a finding
- A page that shows a person's name, address or organisation must require sign-in (`rules: { requireAuth: true }`) or a single-use token. A quote reference (`NRL-123456`) is sequential and guessable, so it does not protect personal data. When reviewing, flag a GET route with no `requireAuth` that renders PII from a reference in the URL
- Never put PII or sensitive identifiers (Defra ID `sub` claims, emails, names) in URL paths or query strings — they are recorded in access logs, proxy logs, google analytics and browser history. Pass them in the request body or headers instead. If a value must appear in a URL, document and justify that decision in the route's OpenAPI description. When reviewing, check consistency: if one endpoint keeps a value out of the URL, a sibling endpoint exposing the same value in the path is a finding

#### SQL injection (`pg`)

- Pass **values** as parameters, never interpolate them into the SQL string. Use placeholders (`$1`, `$2`, …) with the values array as the second arg to `db.query`: `db.query('... WHERE reference = $1', [reference])`. Never build queries with template literals or `+` containing a value (`` `... WHERE reference = '${reference}'` ``).
- SQL identifiers (table/column names) can't be parameterized. Avoid interpolating them at all; if a query genuinely needs a dynamic identifier, the value must come from a hard-coded allowlist (a constant map/array in the code), never from request input.
- Interpolating a **static constant** SQL fragment (e.g. `` `${QUOTE_SELECT_SQL} WHERE q.reference = $1` `` where `QUOTE_SELECT_SQL` is a module constant) is fine — the rule is about dynamic/request-derived data, not constants.
- Single-use or claim-once operations (redeeming a token, claiming a job) must be one atomic `UPDATE ... WHERE <state column> IS NULL ... RETURNING`, never a read followed by a write. Guard on a state column, not on a clock comparison: `now()` is the transaction start time, so a concurrent `UPDATE` that was blocked on the row lock re-evaluates `expires_at > now()` against its own earlier timestamp and can succeed a second time. Record the claim in its own column (e.g. `redeemed_at`) rather than overwriting `expires_at`, so "used" stays distinguishable from "expired".
- When reviewing: flag any template literal or string concatenation inside a `.query(...)` call that contains anything other than a static constant. The values must be in the params array.

### Validation

- if validating any object or response payload, use Joi rather than custom validation
- favour tighter validation over loose validation eg if accepting a string field in a payload, apply a max length if possible and sanitize
- Every free-text field a user types (comments, notes, names, descriptions) that is stored or passed to another service must be sanitised in its Joi schema so markup such as a `<script>` tag is not saved. Use `sanitizedText(max)` from `nrf-library`, which strips `<` and `>` with two plain `replaceAll` calls (no quantifier regex, to avoid ReDoS); chain `.min(1)` on a required field so text that is only angle brackets is rejected. Reuse the shared fragment rather than writing another. Sanitise before any length check so the limit applies to what is stored. Nunjucks autoescape protects the page, but not the stored value or other consumers of it. When reviewing: for every new or changed string field in a payload schema, check it is either sanitised or constrained to a strict pattern or allowlist (a reference, an enum, a number). Flag a bare `Joi.string().max(n)` on free text, even when its output is autoescaped
- always prefer re-using an existing Joi fragment over writing a new inline schema. Before adding a field schema (email, reference, token, name, etc.) or a limit (max length, `2147483647`) to a controller or route, grep the installed `nrf-library` source for it, then check `src/server/common/validation/` (and nearby `form-validation.js` files) for one that already covers it. If a suitable fragment exists, import and reuse it; if two or more places need the same field validation, extract a shared fragment into `src/server/common/validation/` rather than duplicating the rules and messages inline. Duplicated field validation is a frequent source of frontend/backend divergence (e.g. one place accepting an address the other rejects). In the backend, shared fragments live in `src/api/<area>/validation/` (e.g. `src/api/quote/validation/reference-param-schema.js`) — check there before writing an inline schema in a controller. Before writing or editing a payload schema, grep `src/api/<area>/validation/` for the field names you are about to write: if a sibling schema already validates the same field, extract a shared fragment in the same change rather than adding a second copy
- A payload field that is persisted must be validated to the limits of the column it is written to, so bad input fails as a 400 rather than as a 500 at the insert. Read the Liquibase changeset when writing the schema: `VARCHAR(n)` needs `.max(n)`; `DATE` needs a real calendar date (`2026-99-99` passes a shape regex but fails the insert), so check the value round-trips through `Date`; `INT` needs a maximum of 2147483647; a PostGIS `geometry` written with `ST_GeomFromGeoJSON` needs `type` from an allowlist (e.g. `Polygon`, `MultiPolygon`) and a `coordinates` array, as a bare `joi.object()` lets garbage through to fail at the insert as a 500; `NUMERIC(p, s)` needs a matching `precision` and range. Apply the same limits to strings nested in JSONB (e.g. array item labels) where they are also stored or displayed
- Shared field fragments already in `nrf-library` (check `src/server/validation` there before writing one): `emailSchema`, `planningTypeSchema`, `boundaryEntryTypeSchema`, `postcodeSchema`, `sanitizedText`, `referenceParam`. A form adds its own wording with `.messages()`. When a Joi fragment is needed by more than one repo (a field in a payload one service sends and another validates, or a session copy of it), export it from `nrf-library` and import it, rather than rewriting the rules in each repo. A payload schema exported whole (like `quotePatchSchema`) with its fragments private is a finding: the consumers end up with diverging copies. This covers the constants a schema is built from as well as the schema: an allowlist (such as the SSCL test file types), a size limit or a pattern that the sender and the endpoint must agree on is exported from `nrf-library` and imported by both, so a change to the limit or list is one change. This holds when the sender is a form with its own schema (the admin-frontend's multipart form builds the backend's JSON payload): share the allowlist and limit, even though the form's schema as a whole differs. When reviewing, flag a comment such as "the backend has the same limit" or a constant or pattern that mirrors one in another repo: it should be an import from `nrf-library`. Until a shared fragment exists, a hand-written copy must apply the source schema's rules exactly (`joi.date().iso()`, `min(0)`, `precision`, max lengths), not just its field names and types.

### HTTP status codes

- In source code, always use `statusCodes.<name>` rather than literal numbers — this applies to all HTTP status codes, including 4xx and 5xx (e.g. `statusCodes.tooManyRequests` not `429`, `statusCodes.notFound` not `404`)
- Test files are the exception: assert literal status codes (`expect(response.statusCode).toBe(303)`), not constants — see [tests.md](./tests.md#constants-vs-literals-in-expectations). Constants are still fine for stubbing response statuses as test input
- If a needed code is missing from the constants object (e.g. `conflict: 409`), add it to the shared `statusCodes` map in `nrf-library`, bump the library version and update the dependency in each consuming repo. Never add status codes to an individual repo's local constants, as the repos' maps then drift apart
- Import `statusCodes` from `@defra/cdp-validation-kit` if it is available as a dependency: `import { statusCodes } from '@defra/cdp-validation-kit'`. If not available, use the local `src/server/common/constants/status-codes.js` copy. Do not duplicate status code values inline.

## Hapi route & controller conventions

### Frontend POST–Redirect–GET (PRG) pattern

Frontend form POST handlers must follow PRG:

- On validation failure: save errors and submitted values to the session flash, then `h.redirect(request.path).code(statusCodes.redirectAfterPost).takeover()` — never re-render the view directly from a `failAction`
- On success: save data to session then `h.redirect(nextPage).code(statusCodes.redirectAfterPost)`
- Use `statusCodes.redirectAfterPost` (303), not a literal number
- **Every** redirect returned from a POST handler needs `.code(statusCodes.redirectAfterPost)` — including early-return guards and fallback branches (e.g. missing-session redirects), not just the main success path. A bare `h.redirect()` from a POST defaults to 302

This ensures browser back/refresh doesn't re-submit the form.

### Route paths

- Never hard-code a page path (e.g. `'/quote/email'`) in a controller. Import the target page's `routePath` and redirect to that
- Each page's path is defined in its own leaf module `<page>/route-path.js`: a `routeId` const plus `export const routePath`, and nothing else. The module **must stay import-free** — it exists so shared controllers and other pages can import the path without pulling in route registration; if it imports anything, the circular-import problem returns (an ESM TDZ crash at import time). `frontend/src/server/quote/check-your-answers/route-path.js` is the canonical example
- The page's `routes.js` imports `routePath` from `./route-path.js` for route registration, and may re-export it (`export { routePath }`) so existing importers keep working
- Cross-page path imports (`get-next-page.js`, view models, shared controllers) must import from the target page's `route-path.js`, **never its `routes.js`** — `routes.js` pulls in controllers and route registration, which is what creates the cycle (eg `controller-post.js` → a page's `routes.js` → back into `controller-post.js`)
- Pages written before this rule still export `routePath` inline from `routes.js`; they haven't been migrated. When touching such a page, add the leaf module, import it from `routes.js`, and re-export it so existing importers keep working
- View models expose these imported paths to templates — see the Links rule in [html.md](./html.md) for the template side

### Keep routes.js skinny

A page's `routes.js` only wires things together: imports, the OpenAPI block, and the route array. It must not contain handler bodies, lookups, session logic or other helpers.

- The **handler** lives in `controller-post.js` (or `controller-get.js`) in the same folder, exported as an object holding only the method-shorthand `handler`: `export const quoteSubmitController = { async handler(request, h) { ... } }`.
- The route **options** (`validate`, `failAction`, `pre`, payload config) stay in `routes.js`, and the controller is spread in after them: `{ method: 'POST', path: routePath, options: { validate: { payload: formValidation(), failAction: redirectToFormWithValidationErrors } }, ...enterEmailPostController }`. See `quote/check-your-answers/routes.js` and `controller-post.js`.
- If a handler is just a `createPostController(...)` or `requestToUseController(...)` call with a few options, that call may stay inline.
- When reviewing, flag any `async handler(...)`, `handler(...)` or helper function defined in a `routes.js`, and any controller file that carries route `options`.

### Requiring sign-in

- To protect a frontend route with Defra ID, add `rules: { requireAuth: true }` to the route (see `auth/auth-rules.js`). Never set `auth: 'defra-session'` in a page's routes.
- To branch on whether the user is signed in (e.g. skip a page for signed-in users), check `request.auth.credentials`, as `redirect-to-sign-in.js` does. Routes default to auth mode `try`, where `request.auth.isAuthenticated` is true even for a signed-out request, so it must not be used.
- Protected pages still need `page.test.js` coverage of both the signed-out redirect to `/auth/sign-in` and the signed-in render.
- A POST route that requires sign-in must be covered by the signed-out redirect too: `redirectToSignIn` sends a signed-out POST to `/auth/sign-in` (303), and the page returns to its own path as a GET, so the form and its GET page must share a path. The page's own `page.test.js` must assert the signed-out POST returns 303 to `/auth/sign-in`.
- The sign out button shows only on the enter address page and the request to use pages after it. When adding a page at or after the enter address page, add it to `signOutPaths` in `src/config/nunjucks/context/shows-sign-out.js`, with a case in its test. Pages before the enter address page must not be added.

### Error pages

- A handler that renders an error view (e.g. an authentication failure page) must set a 4xx/5xx status with `.code(statusCodes.<name>)` — `h.view()` alone returns 200, which tells browsers, monitoring and analytics that the request succeeded.

### Handler method style

Use method shorthand syntax inside controller objects:

```js
export const myController = {
  async handler(request, h) { ... }
}
```

Do not use arrow function syntax for `handler` (`handler: async (request, h) => { ... }`) — method shorthand is consistent with how Hapi documents its API and matches the pattern used across the codebase. This is a style convention, not a naming rule (the arrow would still be named in stack traces); it applies to Hapi `handler` properties only, and a `const` arrow is fine for helpers.

### Responses

Always return `h.response(payload)` rather than returning a raw object — Hapi will not set status codes or headers on a raw return value. Return `Boom.*()` errors directly (they do not need to be wrapped in `h.response()`).

## Quote helpers (`src/server/quote/helpers/`)

Each helper lives in its own subfolder as `<name>/index.js` alongside `<name>/index.test.js` — consistent with `quote-session-cache/`, `quote-schema/`, etc. Do not place helper files directly in `helpers/`.

## Session (Yar)

- Access the session via `request.yar` inside route handlers
- Use `request.yar.set(key, value)`, `request.yar.get(key)`, and `request.yar.clear(key)` — do not access the underlying storage directly
- Session keys must be camelCase strings (e.g. `'quoteData'`, `'pendingUploadId'`) — never snake_case
- Session data should be validated with Joi when read back, not assumed to be the shape that was written
- Use optional chaining when accessing nested properties from session or cache data (e.g. `quoteData.boundaryGeojson?.intersectingExcludedAreas`). A user can reach any page via direct navigation, a shared link, or an expired session — an unguarded nested access throws a TypeError and returns a 500

## Client-side Javascript (run in the browser)

Server-side code should be used where possible; client-side code should be kept to an absolute minimum, to meet the requirement for progressive enhancement.

### Use CSS for style

If possible, avoid applying style attributes directly to an element using javascript; instead add a CSS class and store the style properties in a CSS file.

### Error handling

- Never silently swallow a caught error (e.g. an empty `catch {}` block or `.catch(() => null)`) — always call `logger.error(error, message)` (the browser logger, imported from the client-side `logger` module) so failures are visible instead of disappearing. This applies even when the UI has a sensible fallback for the failure — the fallback and the log are not mutually exclusive.
