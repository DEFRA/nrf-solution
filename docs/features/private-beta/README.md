# Private beta access

During the private beta the service is open only to the housing developers Natural England has invited. An invited developer enters their email address on the *Enter your email address to access the Manage the nature restoration levy service* page (`/private-beta-signup`), and their browser is let in until the access runs out. The invite list is managed in the admin frontend, on its private beta users pages.

## How it works

The frontend code is in `frontend/src/server/private-beta/`, apart from the backend endpoint.

| Step | Where | What happens |
| --- | --- | --- |
| The access page | `signup/` | The POST validates the address, then asks the backend `POST /private-beta-users/check` (`isInvitedToPrivateBeta` in `common/services/nrf-backend.js`). The address goes in the request body, so it stays out of access logs, and is matched whatever its case. |
| Invited | `signup/controller-post.js`, `helpers/private-beta-access/access-grant/` | The address is stored under a new random id in Redis (cache segment `private-beta-access`) and the id becomes the cookie `private-beta-access` (HttpOnly, SameSite=Lax). The user is sent to the page they were sent to the access page from, or to the start page. The entry is counted. |
| Not invited | `signup/controller-post.js` | The page shows the "not in beta" error with the address as typed, and a warning is logged with the address masked to its first character and its domain, as in `j***@example.com`. The submit is counted. |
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
- The cookie banner's submit (`POST /cookies`). The banner is on the access page, so a visitor must be able to choose before entering an email address. The submit sets only the browser's own cookie, and the cookies page itself is gated.

The list is in `skipped-paths.js` beside the gate.

## Analytics

What is recorded about the access page, and where to see it.

| What | Where | Name |
| --- | --- | --- |
| A page view of the access page by a visitor who has accepted analytics cookies | Google Analytics | The page view every page sends through Google Tag Manager. Nothing is added for this page. |
| A browser let in because its address is invited | CloudWatch, to chart in Grafana | `privateBetaAccessGranted` |
| An address that is not invited | CloudWatch, to chart in Grafana | `privateBetaAccessRefused` |

- The two counts are made by `metricsCounter` from `common/helpers/metrics.js`, once per submit on the access page, whether or not the visitor accepted analytics cookies. A count is a name and a number: it holds no email address and no IP address.
- Not counted: a submit that fails validation, a submit the backend cannot answer, and access that runs out or is withdrawn.
- The counts are switched on in every deployed environment and off locally. To see one in a local log, set `ENABLE_METRICS=true` and `AWS_EMF_ENVIRONMENT=Local`: without the second, the metrics library writes nothing to the log.
- Google Tag Manager loads only where `GTM_ID` is set: dev, test, perf-test and prod in `cdp-app-config`. The local `compose.yml` does not set it.

## How long access lasts

| | Default | Config | Restarted by |
| --- | --- | --- | --- |
| Access | 3 hours | `privateBeta.accessTtl` in `frontend/src/config/config.js`. No environment variable sets it. | Every request through the gate |
| The session that holds the answers | 4 hours | `SESSION_CACHE_TTL`, `SESSION_COOKIE_TTL`. The defaults are the access period plus an hour; a value set for either replaces its default. | The last request that saved something to the session |

The session's default is an hour longer than the access on purpose. When access runs out the user is asked for their email address again, and on returning to the page they came from their answers are still there. A user who comes back later than that starts again from the start page.

Only the session has environment variables, so a value set for the session decides the margin. Keep it above the three hours that access lasts, or a user who is asked for their email address again finds their answers gone.

Signing out of Defra ID does not end the access: it has its own three hours.

## No switch

There are no environment variables for the gate or for how long access lasts.

- The gate is on in every environment. The only off setting is `privateBeta.accessRequired` in `frontend/src/config/config.js`, which is off under the frontend's unit tests; those tests switch it on for their own checks of the gate.
- The access period is `privateBeta.accessTtl` in the same file, also with no environment variable. The session's default is worked out from it, an hour longer. `SESSION_CACHE_TTL` and `SESSION_COOKIE_TTL` can still override the session, and the margin then depends on them.

Anything that uses the service without a browser has to enter an invited email address on the access page first. The performance test plan does so in a separate, untimed step at the start of each iteration (see `performance-tests/README.md`).

## Local development and tests

- Locally the gate is on. Either add an address on the private beta users list in the admin at `http://localhost:3002/private-beta-users` (the admin needs no sign-in locally), or use `nrfjourneytests@gmail.com`, which the journey tests add when they find it missing.
- The journey tests enter the invited address in their `Before` hook. A scenario tagged `@without-private-beta-access` starts without it.
- The Notify seed tools under `.ai/skills/tools/notify/` enter it over HTTP.
- To test a page in the browser, enter an invited email address on the access page first.
