# Javascript coding guidelines

## Checklist

Re-check every changed file against this list before committing. Each line is a rule from the sections below, where the detail and reasons are.

- [ ] No function over ~20 lines without a named helper; controllers only orchestrate. (Functions)
- [ ] Two or more params → one object param, including a new function with just two (`fn(request, quote)` → `fn({ request, quote })`); update every caller and test. (Functions)
- [ ] JSDoc on every function taking a structured param, describing what callers really pass, including test helpers and one-line arrow functions. (Functions)
- [ ] Every returned property is typed as optional when its source is optional, or the function guarantees it. (Functions)
- [ ] Functional patterns, not classes, unless there's a strong reason. (Functional / classes)
- [ ] No comment that restates the code. (Comments)
- [ ] Every detail needed to diagnose, such as an id or type, is in the log message, never personal data; the context holds only ECS fields (`event.action`), because CDP drops any other. (Logging)
- [ ] Prod-only behaviour branches on `config.get('cdpEnvironment')`, never `NODE_ENV`. (Config)
- [ ] Outbound HTTP only through a service module, with the tracing header and a config base URL. (Services)
- [ ] A migration updates the DB diagram, and every list of the table's columns (inserts, selects, mappers, comparators, schemas, OpenAPI, fixtures). (Database changes)
- [ ] An update that replaces a column also clears the stored values worked out from it, or writes their recomputed values, in the same `UPDATE`. (Database changes)
- [ ] SQL values are `$n` parameters, never interpolated. (SQL injection)
- [ ] Every payload, upstream response and session read has a Joi schema limited to its column, free text uses `sanitizedText`, and chains, limits and allowlists `nrf-library` already has are imported. (Validation)
- [ ] `statusCodes.<name>` in source, never a literal number. (HTTP status codes)
- [ ] Page paths come from the target's `route-path.js`, never hard-coded or from `routes.js`. (Route paths)
- [ ] Every redirect from a POST has `.code(statusCodes.redirectAfterPost)`. (PRG)
- [ ] `routes.js` holds no handler or helper bodies. (Keep routes.js skinny)
- [ ] Session reads use optional chaining. (Session)
- [ ] Dates, money, numbers and addresses shown to users use the `nrf-library` formatters. (Formatting values shown to users)

## Functions

- Use short, single-purpose functions. Any over 75 lines will be failed by SonarQube, but aim to make them shorter. When a handler or function grows beyond ~20 lines, look for a named helper to extract — especially for logic that can be tested independently (rate limiting, cache reads, transformations). Keep controllers thin: they should orchestrate calls to helpers, not contain the logic themselves.
- If there are multiple function params, use an object param instead
- JSDoc every function that takes a structured param (all params, private and test helpers too), typed as callers really pass it (`import('@hapi/hapi').Request`); reuse or add a `@typedef` in the repo rather than repeat an inline shape (`Db` in the backend). When you add or tighten a typedef (`number[]` → `[number, number]`), grep the repo for every other spelling of that shape, including `ReturnType<typeof fn>` and sibling typedefs with the same field, and switch each copy in the same change.
- Keep JSDoc directly above its function.
- `@returns` covers every path: a property from an optional source is optional or guaranteed.
- Name every function (a `const` arrow counts; short inline callbacks are fine) and prefer named exports; a page-level default export is still a named function.

## Comments

- Comment only the why that the code and names can't show (a constraint, workaround or ordering), in a line or so, matching the surrounding code's comment density. Don't restate the code or what the change does, or repeat a comment another file holds; no file paths or Jira keys (lint), which rot.

## Functional / classes

- Favour functional patterns over classes in all JavaScript (server and client): write plain functions, closures and object literals, and pass state in as params. Use a class only where there's a strong reason, such as extending a built-in (`Error`) or a library that requires one, and say why in a one-line comment.

## Native methods

- Prefer built-in native methods over manual or library reimplementations (`structuredClone(x)` over `JSON.parse(JSON.stringify(x))`).
- Don't add an npm dependency for what a few lines of native code can do (e.g. escaping the five HTML special characters with `replaceAll`, rather than adding `lodash` for `escape`). Every dependency widens the surface for npm vulnerabilities, and in `nrf-library` it is installed by every consuming repo.

## Formatting values shown to users

- Format dates, money and addresses with `nrf-library`'s `formatDate`, `formatDateTime`, `formatCurrency` and `formatAddress`, in view models, Nunjucks filters and emails alike, so a value reads the same everywhere. Convert UTC timestamps to UK time first. For a format the library lacks (a plain number), add a helper there rather than a local formatter.

## Server-side code

### Config

- Config is for values that differ between environments (read with `config.get`); a value that's the same everywhere is a constant. Don't add a setting, env var or `isTest` default only for tests: a test changes config with `config.set` and restores it, and test plans use the cookies and routes a user would. Test-only settings ship to production and fork its behaviour.
- Non-secret env vars go in `compose.yml`; secrets in `compose.override.yml` locally (name only in `compose.override.template.yml`) and the CDP portal when deployed. List a new `env:` key wherever its siblings are listed (compose files, README config table) and note its deployment wiring in the PR.
- To make behaviour differ between deployed environments (eg only in prod), branch on `config.get('cdpEnvironment')` (`local`, `dev`, `test`, `perf-test`, `ext-test`, `prod`, …), never on `NODE_ENV`. Every CDP environment runs with `NODE_ENV=production`, so `NODE_ENV` cannot tell prod from test. For an example in code, see `isProd` in admin-frontend `src/server/routes/quote/get-quote.js`; for a config value that must be set in prod only, see the `naturalEnglandOperationsEmailAddress` format check in backend `src/config.js`
- Read config inside functions, not at module scope (lint), because a module-level read is frozen at first import and a test can't change it.

### Logging

- `logger.error(error, message)`; `logger.info({ event: { action } }, message)` (and `warn`): the error instance or ECS context first, as lint enforces.
- CDP drops log fields outside its [ECS schema](https://github.com/DEFRA/cdp-documentation/blob/main/how-to/logging.md), so put what's needed to diagnose (ids, types, filenames) in the message and use ECS fields such as `event.action` only to filter. Never log personal data (emails, names, addresses), even partly masked.
- Prefer `createLogger` in a module over passing `request.logger` in.

### Services

- Code that talks to an external system lives in a service module (`src/services/` backend, `src/server/common/services/` frontend); pure helpers go in `common/helpers/`.
- Outbound HTTP goes only through a service module wrapping Wreck, modelled on frontend `nrf-backend.js`: tracing header, base URL from its own config var; on failure `logger.error(error, message)` and rethrow, or `Boom.internal(message, error)` when the user must see a set error page. `fetch` only to stream a raw `Response` back.
- Consider a retry for calls that don't block the user.

### Database changes

- A Liquibase changeset that adds, drops or alters a column or table must update the database diagram (`backend/docs/quote-database-diagram.md`) in the same PR: the ERD, its nullability annotations (`NOT NULL` columns carry no "nullable" note) and the Notes section. Run the `generate-db-diagram` skill or edit by hand, then re-read the diagram's prose for statements the migration has made untrue
- After adding or changing a column, grep for the name of a sibling column and update every place that enumerates the table's columns: insert and select lists, row mappers, change-detection comparators (e.g. `hasEdpChanged`), validation schemas, OpenAPI blocks and fixtures. A column that is stored but not compared or returned is a finding unless the omission is deliberate and commented
- When an update replaces a column that other stored values were worked out from (e.g. `quotes.boundary_geodata`, from which `quotes.lpas` is looked up), clear those values in the same `UPDATE`, or recompute them first and write them in that `UPDATE`, and test it with a row that already holds the old derived value

### Security

- Never look up a request-derived key (query, param, payload) in a plain object literal: inherited names such as `constructor`, `toString` and `__proto__` resolve to functions or objects, so a `?? fallback` never runs. Use a `Map` (`map.get(key) ?? fallback`) or `Object.hasOwn(obj, key)`, and test the lookup with `constructor` and `__proto__` as inputs.
- Nunjucks `autoescape: true` HTML-encodes output but does NOT prevent JS injection inside `<script>` blocks — any `{{ variable }}` rendered inside a JS string literal must either be validated against a strict allowlist (e.g. `/^GTM-[A-Z0-9]+$/`) or use the `| dump` filter to JSON-encode it safely
- Don't let an endpoint tell a caller whether a record exists unless they've proved they own it. For example, a redeem endpoint that answers `not_found` for an unknown reference but `invalid` for a real reference with a wrong token lets anyone probe which references exist. Return the same response for both cases unless the caller needs the distinction, and if so say why in the route's OpenAPI description.
- A page that shows a person's name, address or organisation must require sign-in (`rules: { requireAuth: true }`) or a single-use token. A quote reference (`NRL-123456`) is sequential and guessable, so it does not protect personal data.
- Never put PII or sensitive identifiers (Defra ID `sub` claims, emails, names) in URL paths or query strings — they are recorded in access logs, proxy logs, google analytics and browser history. Pass them in the request body or headers instead. If a value must appear in a URL, document and justify that decision in the route's OpenAPI description.

#### SQL injection (`pg`)

- Pass **values** as parameters, never interpolate them into the SQL string. Use placeholders (`$1`, `$2`, …) with the values array as the second arg to `db.query`: `db.query('... WHERE reference = $1', [reference])`. Never build queries with template literals or `+` containing a value (`` `... WHERE reference = '${reference}'` ``).
- SQL identifiers (table/column names) can't be parameterized. Avoid interpolating them at all; if a query genuinely needs a dynamic identifier, the value must come from a hard-coded allowlist (a constant map/array in the code), never from request input.
- Interpolating a **static constant** SQL fragment (e.g. `` `${QUOTE_SELECT_SQL} WHERE q.reference = $1` `` where `QUOTE_SELECT_SQL` is a module constant) is fine — the rule is about dynamic/request-derived data, not constants.
- Single-use or claim-once operations (redeeming a token, claiming a job) must be one atomic `UPDATE ... WHERE <state column> IS NULL ... RETURNING`, never a read followed by a write. Guard on a state column, not on a clock comparison: `now()` is the transaction start time, so a concurrent `UPDATE` that was blocked on the row lock re-evaluates `expires_at > now()` against its own earlier timestamp and can succeed a second time. Record the claim in its own column (e.g. `redeemed_at`) rather than overwriting `expires_at`, so "used" stays distinguishable from "expired".

### Validation

- Validate every request payload, upstream response and session read with Joi, as tightly as the data allows. Every POST has `options.validate.payload` (`joi.object({})` for a Continue-only form). A branch on another service's response checks for the success value, so a missing or unexpected one fails closed.
- Free text a user types that is stored or passed on uses `sanitizedText(max)` from `nrf-library` (`.min(1)` if required), so markup isn't saved; Nunjucks escaping protects only the page.
- A persisted field is limited to its column, so bad input fails as a 400, not a 500 at the insert: `VARCHAR(n)` → `.max(n)`, `INT` → `.max(2147483647)`, `DATE` → a real calendar date, PostGIS geometry → an allowlisted `type` and `coordinates`, `NUMERIC(p, s)` → matching precision and range; JSONB strings too.
- Before writing a Joi chain, limit, pattern or allowlist, grep `node_modules/@defra/nrf-library/src` and the repo's validation folders and import what's there, bumping the library when its newest tag has it. What a sender and an endpoint must agree on is exported from `nrf-library`: fragments and constants, not just the whole schema.

### HTTP status codes

- In source code, always use `statusCodes.<name>` rather than literal numbers — this applies to all HTTP status codes, including 4xx and 5xx (e.g. `statusCodes.tooManyRequests` not `429`, `statusCodes.notFound` not `404`)
- Import `statusCodes` from the repo's `common/constants/status-codes.js`, which re-exports `nrf-library`'s; add a missing code to the library.

## Hapi route & controller conventions

### Frontend POST–Redirect–GET (PRG) pattern

Frontend form POST handlers must follow PRG:

- On validation failure: save errors and submitted values to the session flash, then `h.redirect(request.path).code(statusCodes.redirectAfterPost).takeover()` — never re-render the view directly from a `failAction`
- On success: save data to session then `h.redirect(nextPage).code(statusCodes.redirectAfterPost)`
- **Every** redirect returned from a POST handler needs `.code(statusCodes.redirectAfterPost)` — including early-return guards and fallback branches (e.g. missing-session redirects), not just the main success path. A bare `h.redirect()` from a POST defaults to 302

This ensures browser back/refresh doesn't re-submit the form.

### Route paths

- Never hard-code a page path in source (controllers, helpers, view models): import it from the target page's `route-path.js`, a leaf module with no imports that holds only `routeId` and `export const routePath`, so anything can import it without a circular import. Never import a path from `routes.js`, which pulls in controllers.
- A page still exporting `routePath` from `routes.js` gets a `route-path.js` when you touch it, re-exported from `routes.js` for existing importers.
- View models expose these imported paths to templates — see the Links rule in [html.md](./html.md) for the template side

### Keep routes.js skinny

A page's `routes.js` only wires things together: imports, the OpenAPI block, and the route array. It must not contain handler bodies, lookups, session logic or other helpers.

- The **handler** lives in `controller-post.js` (or `controller-get.js`) in the same folder, exported as an object holding only the method-shorthand `handler`: `export const quoteSubmitController = { async handler(request, h) { ... } }`.
- The route **options** (`validate`, `failAction`, `pre`, payload config) stay in `routes.js`, and the controller is spread in after them: `{ method: 'POST', path: routePath, options: { validate: { payload: formValidation(), failAction: redirectToFormWithValidationErrors } }, ...enterEmailPostController }`. See `quote/check-your-answers/routes.js` and `controller-post.js`.
- If a handler is just a `createPostController(...)` or `requestToUseController(...)` call with a few options, that call may stay inline.

### Requiring sign-in

- To protect a frontend route with Defra ID, add `rules: { requireAuth: true }` to the route (see `auth/auth-rules.js`). Never set `auth: 'defra-session'` in a page's routes.
- To branch on whether the user is signed in (e.g. skip a page for signed-in users), check `request.auth.credentials`, as `redirect-to-sign-in.js` does. Routes default to auth mode `try`, where `request.auth.isAuthenticated` is true even for a signed-out request, so it must not be used.
- Protected pages still need `page.test.js` coverage of both the signed-out redirect to `/auth/sign-in` and the signed-in render.
- A POST route that requires sign-in must be covered by the signed-out redirect too: `redirectToSignIn` sends a signed-out POST to `/auth/sign-in` (303), and the page returns to its own path as a GET, so the form and its GET page must share a path. The page's own `page.test.js` must assert the signed-out POST returns 303 to `/auth/sign-in`.
- The sign out button shows only on the enter address page and the request to use pages after it. When adding a page at or after the enter address page, add it to `signOutPaths` in `src/config/nunjucks/context/shows-sign-out.js`, with a case in its test. Pages before the enter address page must not be added.

### Error pages

- A handler that renders an error view (e.g. an authentication failure page) must set a 4xx/5xx status with `.code(statusCodes.<name>)` — `h.view()` alone returns 200, which tells browsers, monitoring and analytics that the request succeeded.

### Handler method style

- Write a controller's `handler` in method shorthand (`async handler(request, h) {}`), not as an arrow property.

### Responses

Always return `h.response(payload)` rather than returning a raw object — Hapi will not set status codes or headers on a raw return value. Return `Boom.*()` errors directly (they do not need to be wrapped in `h.response()`).

## Quote helpers (`src/server/quote/helpers/`)

Each helper lives in its own subfolder as `<name>/index.js` alongside `<name>/index.test.js` — consistent with `quote-session-cache/`, `quote-schema/`, etc. Do not place helper files directly in `helpers/`.

## Session (Yar)

- Use `request.yar.get/set/clear`, never the storage underneath.
- Session keys must be camelCase strings (e.g. `'quoteData'`, `'pendingUploadId'`) — never snake_case
- Use optional chaining when accessing nested properties from session or cache data (e.g. `quoteData.boundaryGeojson?.intersectingExcludedAreas`). A user can reach any page via direct navigation, a shared link, or an expired session — an unguarded nested access throws a TypeError and returns a 500

## Client-side Javascript (run in the browser)

Server-side code should be used where possible; client-side code should be kept to an absolute minimum, to meet the requirement for progressive enhancement.

### Use CSS for style

If possible, avoid applying style attributes directly to an element using javascript; instead add a CSS class and store the style properties in a CSS file.

### Error handling

- Never silently swallow a caught error (e.g. an empty `catch {}` block or `.catch(() => null)`) — always call `logger.error(error, message)` (the browser logger, imported from the client-side `logger` module) so failures are visible instead of disappearing. This applies even when the UI has a sensible fallback for the failure — the fallback and the log are not mutually exclusive.
