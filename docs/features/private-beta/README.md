# Private beta access

During the private beta the service is open only to the housing developers Natural England has invited. An invited developer enters their email address on the *Enter your email address to access the Manage the nature restoration levy service* page (`/private-beta-signup`), and their browser is let in until the access runs out. The invite list is managed in the admin frontend, on its private beta users pages.

## How it works

The frontend code is in `frontend/src/server/private-beta/`, apart from the backend endpoint.

| Step | Where | What happens |
| --- | --- | --- |
| The access page | `signup/` | The POST validates the address, then asks the backend `POST /private-beta-users/check` (`isInvitedToPrivateBeta` in `common/services/nrf-backend.js`). The address goes in the request body, so it stays out of access logs, and is matched whatever its case. |
| Invited | `signup/controller-post.js`, `helpers/private-beta-access/access-grant/` | The address is stored under a new random id in Redis (cache segment `private-beta-access`) and the id becomes the cookie `private-beta-access` (HttpOnly, SameSite=Lax). The user is sent to the page they were sent to the access page from, or to the start page. The browser being let in is recorded as a metric. |
| Not invited | `signup/controller-post.js` | The page shows the "not in beta" error with the address as typed, and a warning is logged with the address masked to its first character and its domain, as in `j***@example.com`. The submit is recorded as a metric. |
| The limit on refused attempts | `helpers/private-beta-rate-limit/` | Before the invite list is read, the submit is counted in Redis against the caller's IP address, and an invited email address is given its point back. Over the limit, the submit is answered with a 429 and the error page. See [Refused attempt limit](#refused-attempt-limit). |
| The gate | `helpers/private-beta-access/` | A server-level `onPreHandler` registered first in `server.js`, so that it runs ahead of the redirect to Defra ID sign-in and of the journey session guards. |
| Reading the list | `backend/src/services/db/private-beta-users/has-private-beta-user.js`, called by the check endpoint's controller | `SELECT 1 FROM private_beta_users WHERE email = $1 LIMIT 1`. It is read on every page request. |

### What the gate does with a request

1. Skipped paths are let through (see below).
2. Without access, because the browser holds no access cookie or its cache entry has expired, the browser is sent to the access page: a 302 for a GET and a 303 for anything else, so a submitted form is not sent again. The path and query string of a page request are remembered in the session as `privateBeta.redirectTo`, so the user comes back to that page after entering an email address. Requests a page makes for data (map tiles, the OS Names proxy, browser logs) are refused the same way but never replace the remembered page.
3. With access, the period of access starts again. On a page request the backend is also asked whether the address is still invited. If it is not, the entry is dropped, the cookie is cleared, the masked address is logged, and the browser is sent to the access page. Requests a page makes for data are not asked, because a single map pan makes dozens of them; a removed user is caught on their next page.
4. If the backend cannot answer, the request fails with the error page. Access is never granted because the list could not be read.

### What is not gated

- The access page itself.
- Static assets (`/public/*`) and `/favicon.ico`.
- `/health` and `/version`.
- The sign-in endpoints: `/auth/sign-in`, `/auth/sign-out`, `/auth/change-organisation`, `/login/return` and `/login/signed-out`. They must keep working when access runs out during a sign-in.
- `/admin/tile-cache`, a service call with its own API key.
- The cookie banner's submit (`POST /cookies`). The banner is on the access page, so a visitor must be able to choose before entering an email address. It gives no access: it changes the browser's own cookie choice and the form's error message held in the session, nothing more. The cookies page itself is gated.

The list is in `skipped-paths.js` beside the gate.

## Analytics

What is recorded about the access page, and where to see it.

| What | Where | Name |
| --- | --- | --- |
| A page view of the access page by a visitor who has accepted analytics cookies | Google Analytics | The page view every page sends through Google Tag Manager. Nothing is added for this page. |
| A browser let in because its address is invited | CloudWatch, to chart in Grafana | `privateBetaAccessGranted` |
| An address that is not invited. Narrower than a refused attempt: a submit the backend cannot answer is not recorded. | CloudWatch, to chart in Grafana | `privateBetaAccessRefused` |

- The two metrics are sent by `metricsCounter` from `common/helpers/metrics.js`, once per submit on the access page, whether or not the visitor accepted analytics cookies. A metric is a name and a number: it holds no email address and no IP address.
- Not recorded: a submit that fails validation, a submit the backend cannot answer, a submit turned away by the refused attempt limit, and access that runs out or is withdrawn.
- The metrics are switched on in every deployed environment and off locally. To see one in a local log, set `ENABLE_METRICS=true` and `AWS_EMF_ENVIRONMENT=Local`. Without the second, the library tries the CloudWatch agent's port, and every submit that should be recorded logs the error `connect ECONNREFUSED 0.0.0.0:25888` instead of a metric.
- Google Tag Manager loads only where `GTM_ID` is set: dev, test, perf-test and prod in `cdp-app-config`. The local `compose.yml` does not set it, but `compose.override.template.yml`, which [the setup page](../../setup.md) has you copy, pre-fills a placeholder. On a standard local stack the scripts load against a container that records nothing.

## How long access lasts

| | Default | Config | Restarted by |
| --- | --- | --- | --- |
| Access | 3 hours | `privateBeta.accessTtl` in `frontend/src/config/config.js`. No environment variable sets it. | Every request through the gate |
| The session that holds the answers | 4 hours | `SESSION_CACHE_TTL`, `SESSION_COOKIE_TTL`. The defaults are the access period plus an hour; a value set for either replaces its default. | The last request that saved something to the session |

The session's default is an hour longer than the access on purpose. When access runs out the user is asked for their email address again, and on returning to the page they came from their answers are still there. A user who comes back later than that starts again from the start page.

Only the session has environment variables, so a value set for the session decides the margin. Keep it above the three hours that access lasts, or a user who is asked for their email address again finds their answers gone.

Signing out of Defra ID does not end the access: it has its own three hours.

## Refused attempt limit

The access page limits how fast one IP address can have email addresses refused: three a second. That slows down anyone who enters email addresses one after another to find out who is on the invite list. It does not stop them, because one IP address can still make about 259,000 attempts a day. The count is kept in Redis, on the session cache's connection, so every instance of the service shares one limit.

| | Value | Config |
| --- | --- | --- |
| Refused attempts allowed per IP address | 3 | `privateBeta.rateLimit.points` in `frontend/src/config/config.js`. No environment variable sets it. |
| How long the count lasts | 1 second | Not a setting. The limiter keeps one second as a constant, in `frontend/src/server/private-beta/helpers/private-beta-rate-limit/index.js` |

- **What counts:** a submit that is refused, because the email address is not on the list or the backend cannot answer. Every submit takes a point while the invite list is read, and an invited email address is given its point back, so only refused attempts add up. The journey tests, which enter an invited email address only, never meet the limit. A submit that fails validation is turned back before it is counted.
- **Over the limit:** the window starts with the first attempt that counts. Once an IP address has three, its next submits are answered with a 429 and the generic error page ("Something went wrong", "Try again later") until the second has passed, whether or not the email address is invited. On a shared network, three wrong email addresses typed within a second hold everyone on that network for that second. The response carries a `Retry-After` header.
- **The IP address:** the last entry of the `X-Forwarded-For` header, which the platform's load balancer adds and a caller cannot choose. Without the header it is the IP address the request came from. The session is never used, because dropping the cookie would reset the count.
- **Logs:** a limited attempt writes the warning `Private beta access attempt turned away by the rate limit`. It names neither the IP address nor the email address.
- **If Redis cannot be reached:** the submit fails with the error page. Nobody is let in because the count could not be kept.

The limiter is `rate-limiter-flexible`'s `RateLimiterRedis`, set up like the one for browser logs, which stays in memory.

To try it locally, send four submits of an email address that is not invited within one second. They need the session cookie and the CSRF token from one GET of the page. No `X-Forwarded-For` header is needed: nothing stands in front of the local service, so every submit is counted against the same IP address. If you do send one, keep it the same on each submit, because locally its value is the IP address counted. The first three answer 303 and the fourth 429.

## No switch

There are no environment variables for the gate, for how long access lasts or for the limit.

- The gate is on in every environment. The only off setting is `privateBeta.accessRequired` in `frontend/src/config/config.js`, which is off under the frontend's unit tests; those tests switch it on for their own checks of the gate.
- The access period is `privateBeta.accessTtl` in the same file, also with no environment variable. The session's default is worked out from it, an hour longer. `SESSION_CACHE_TTL` and `SESSION_COOKIE_TTL` can still override the session, and the margin then depends on them.
- The limit is `privateBeta.rateLimit.points` in the same file, and it is 3 everywhere, tests included. The window is always one second. A test that makes several refused submits in a row sets a higher allowance itself before its server is built.

Anything that uses the service without a browser has to enter an invited email address on the access page first. The performance test plan does so in a separate, untimed step at the start of each iteration (see `performance-tests/README.md`).

## Local development and tests

- Locally the gate is on. Either add an address on the private beta users list in the admin at `http://localhost:3002/private-beta-users` (the admin needs no sign-in locally), or use `nrfjourneytests@gmail.com`, which the journey tests add when they find it missing.
- The journey tests enter the invited address in their `Before` hook. A scenario tagged `@without-private-beta-access` starts without it.
- The Notify seed tools under `.ai/skills/tools/notify/` enter it over HTTP.
- To test a page in the browser, enter an invited email address on the access page first.
