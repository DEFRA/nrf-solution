# Authentication (DEFRA ID)

> **AI agents / developers:** read this before changing anything under `frontend/src/server/auth/`,
> `frontend/src/server/plugins/defra-identity.js`, or session handling. It reflects the real code.

Defra ID auth is OAuth 2.0 / OpenID Connect (Authorization Code flow) built **manually** on
top of `@hapi/yar`. The sign-in redirect and code-for-token exchange are hand-rolled in the
controller (to inject `serviceId` and control the redirect flow). Sessions are server-side; the
browser only holds an opaque session id.

## Key files

| File                                                | Responsibility                                                                                                           |
|-----------------------------------------------------| ------------------------------------------------------------------------------------------------------------------------ |
| `frontend/src/server/auth/controller.js`            | All route handlers: sign-in redirect, callback (and sign-in error page), sign-out, sign-out callback                       |
| `frontend/src/server/auth/sign-out.js`              | `signOutThroughDefraId()`: ends the service session, then redirects a posted sign-out form to Defra ID's end session endpoint |
| `frontend/src/server/auth/sign-out-form.js`         | The hidden fields a sign-out form carries for Defra ID (`id_token_hint`, `post_logout_redirect_uri`, `state`) and their Joi keys |
| `frontend/src/server/auth/index.js`                 | Registers the auth routes                                                                                                 |
| `frontend/src/server/auth/auth-rules.js`            | `registerAuthRules()`: the `rules: { requireAuth: true }` route setting that protects a route with `defra-session`      |
| `frontend/src/server/plugins/defra-identity.js`     | Registers the `defra-session` custom yar scheme; validates the access token on each request (tokens are never refreshed — an expired token drops the session); `createUserSession()` |
| `frontend/src/server/auth/auth-urls.js`             | Auth path constants (`/auth/sign-in`, `/login/return`, ...), the `defra-session` strategy name and the change-organisation query param |
| `frontend/src/server/auth/change-organisation.js`   | `GET /auth/change-organisation`: stores `redirectTo`, then starts a sign-in that forces the Defra ID organisation picker |
| `frontend/src/server/auth/get-organisation-from-auth-token.js` | Derives the organisation (id, name) and relationship type (`Employee`, `Agent` or `Citizen`) from the token's `currentRelationshipId` / `relationships` claims |
| `frontend/src/server/auth/get-defra-account-url.js` | Builds the absolute URL of the user's Defra ID account page on `defraId.baseUrl`                                          |
| `frontend/src/server/auth/get-oidc-config.js`       | Fetches OIDC discovery doc from `defraId.baseUrl` + `defraId.wellKnownPath`, memoised in-process (fetched once per process on first use, not per sign-in) |
| `frontend/src/server/common/helpers/safe-redirect.js` | `isSafeRedirect` / `getSafeRedirect`: prevents open-redirect on post-login return                                       |
| `frontend/src/server/auth/redirect-to-sign-in.js`   | `onPreHandler` extension: sends signed-out GETs for protected routes to `/auth/sign-in`, remembering the requested path         |
| `frontend/src/server/private-beta/helpers/private-beta-access/` | The private beta gate: an `onPreHandler` extension, registered before the DEFRA Identity plugin so that it runs first. See [private-beta](../../private-beta/README.md) |
| `frontend/src/server/common/helpers/session-cache/` | Yar server-side cache (Redis prod / memory local)                                                                        |
| `frontend/src/config/config.js`                     | `defraId.*` and `session.*` config                                                                                       |

## Auth strategies & route protection

Registered in `defra-identity.js`:

- **`defra-session`** — custom `yar-session` scheme: reads `sessionId` from Yar, loads the
  session from cache and checks the access token is unexpired, else returns `unauthenticated`.
  This is the only auth strategy; the sign-in handshake is hand-rolled in the controller (no Bell).

`defra-session` is the server default in **`try` mode**, so every page knows whether the user is
signed in (`request.auth.isAuthenticated`) without being rejected when they aren't. A route
that must be protected opts in with `rules: { requireAuth: true }` (see `auth/auth-rules.js`);
never set `auth: 'defra-session'` in a page's routes. The OIDC discovery document is
**not** fetched at boot — it's fetched lazily on the first sign-in/out (then memoised) — so a
transient Defra outage at startup no longer disables auth.

Routes currently protected with `rules: { requireAuth: true }` (each page's `routes.js`):

- `GET`/`POST /request-to-use/enter-address`
- `GET /request-to-use/review-details`
- `GET /request-to-use/read-this`
- `GET`/`POST /request-to-use/check-your-answers`
- `GET /request-to-use/confirmation`
- `GET`/`POST /request-to-use/change/enter-address`

The `defra-session` scheme reports unauthenticated **without** an error, so Hapi passes
signed-out requests through to the handler lifecycle with empty credentials
(`request.auth.credentials` is unset) rather than rejecting them. The `redirectToSignIn`
`onPreHandler` extension relies on that to redirect to sign-in.

**Private beta gate.** During the private beta, every request needs an invited email address
before it reaches a page (see [private-beta](../../private-beta/README.md)). The gate is
registered before this plugin, so a signed-out visitor without access who opens a protected
page is sent to the access page, not to Defra ID. The page is remembered as
`privateBeta.redirectTo`; the user enters their email address, and only then does
`redirectToSignIn` send them to Defra ID and back. The `/auth/*` and `/login/*` endpoints are
not gated, so a sign-in that began with access also finishes when access has run out.

## Returning to the requested page after sign-in

When a signed-out user makes a GET request to a protected route (e.g. `/request-to-use/enter-address`), the
`redirectToSignIn` `onPreHandler` extension (registered by the DEFRA Identity plugin) stores the
requested path in the Yar session as `redirectTo` and redirects the user straight to `/auth/sign-in`. After a
successful sign-in, the OAuth callback (`/login/return`) redirects to that stored path, falling
back to the start page when none was captured. The value is validated as a relative path
(`getSafeRedirect`) both before it is stored and before the final redirect, to prevent open
redirects; `getSafeRedirect` itself returns the start page for anything unsafe. Only GET requests
are captured, and the `/auth/*` routes are excluded so a signed-out request for e.g.
`/auth/sign-out` is never bounced back to that URL after login.

## Routes

| Route                     | Auth            | Purpose                                                                    |
| ------------------------- | --------------- | -------------------------------------------------------------------------- |
| `GET /auth/sign-in`       | `false`         | Build authorization URL, store CSRF `state` in Yar, 302 to Defra ID        |
| `GET /login/return`       | `false`         | OAuth callback: verify `state`, exchange `code` for tokens, create session. Failures render `auth/sign-in-error.njk` with a 400 (OAuth error, bad state, missing code) or 500 (token exchange failed) |
| `GET /auth/change-organisation` | `false`   | Store the safe `redirectTo` query value in Yar, 302 to `/auth/sign-in?change-organisation=true`. Sign-in then adds `forceReselection=true` so Defra ID shows the organisation picker again |
| `POST /auth/sign-out`     | `defra-session`, `try` mode (set directly) | Drop session from cache, clear Yar and every journey's answers (`clearAllSessionData`), store the safe `redirectTo` query value as `signedOutRedirectTo`, 307 to Defra ID `end_session_endpoint` so the browser posts the form's fields there. A POST whose session has ended clears every journey's answers and gets a 303 to the start page |
| `GET /login/signed-out`   | `false`         | Defra ID post-logout callback: verify `state`, failsafe session clear, 302 to `signedOutRedirectTo` (start page when none) |

`/auth/sign-out` sets `options: { auth: { strategy: 'defra-session', mode: 'try' } }` directly rather than
`rules.requireAuth`, so a signed-out POST reaches the handler instead of being sent to sign in — the "never set `auth`
directly" guidance above is for journey pages.

## Signing out

Signing out fully logs the user out of Defra ID (B2C), not just the local session. Defra ID's end session
endpoint takes three parameters:

- `id_token_hint` — the raw `idToken` from the session (needed for the provider to honour
  `post_logout_redirect_uri`).
- `post_logout_redirect_uri` — `<frontendBaseUrl>/login/signed-out`. Must be pre-registered
  with Defra Customer Identity against this app's client, otherwise the Defra IdP Hub ignores
  it and the user lands on the generic Defra sign-out page instead of returning to the app.
- `state` — the session's `signOutState`, a random value made at sign-in.

**They are sent in a form POST, not a URL.** The onboarding guide ([page 22](./Technical%20onboarding%20guide%20for%20core%20service%20-%20Overview.pdf))
recommends a POST whenever `id_token_hint` is sent, because the id token can make a URL too long. On CDP it did:
a user with several organisation links has a large id token, and the SSL sidecar in front of the frontend reset the
connection on the redirect carrying it, so the browser got a 502.

The service doesn't use JavaScript to submit the form, as the guide's example does. Instead, each form that signs
the user out carries the three fields as hidden inputs (`partials/sign-out-fields.njk`, filled from the
`signOutFormFields` template context) and posts to the service:

- the **Sign out** button in the service navigation (a form in the `navigationEnd` slot), shown when signed in on the
  enter address page, the pages after it and the commitment certificate page. It posts to `POST /auth/sign-out`.
- the **You have updated your email address** page (`/request-to-use/check-email`). Choosing to sign in again posts
  the page's own form, with the fields, and signs the user out returning to `/request-to-use/enter-address`.

Both call `signOutThroughDefraId()`, which drops the session from the cache and clears Yar. The Sign out button clears every
journey's answers (`clearAllSessionData`, as the start page does); signing in again clears only the account answers, so
the user carries on with their request. It then stores `signedOutRedirectTo` and `signOutState`, and
**redirects with a 307** to the `end_session_endpoint` (from the
discovery document). A 307 makes the browser send the same POST, body and all, to Defra ID. So Defra ID also
receives any other fields the form has (`checkEmail` and `csrfToken` on the check email page). The 307 clears the
`csrfToken` cookie, so a token passed on is no longer valid and the next page makes a new one. `POST /auth/sign-out`
skips the CSRF check so the header form has no token to pass on; the session cookie is `SameSite=Lax`, so a
cross-site post arrives signed out and does nothing. The sign-out fields are rendered with the page, so a page left
open sends the id token of the session it was rendered in. Signing out does not end private beta access, which keeps
its own three hours (see [private-beta](../../private-beta/README.md)).

The CSP `form-action` directive is enforced on every redirect after a form submission, so every host in Defra ID's
sign-out chain must be listed in it: `defraId.baseUrl` plus `defraId.cspRedirectHosts` (`DEFRA_ID_REDIRECT_HOSTS`).

The Defra ID stub's end session endpoint takes a POST too, as real Defra ID's does, from stub version 0.39.0
([cdp-defra-id-stub#46](https://github.com/DEFRA/cdp-defra-id-stub/pull/46)), which `compose.yml` pins. An older stub
image only takes a GET, so signing out against it gets a 404.

Defra ID signs the user out of B2C and any upstream IdPs, then redirects (GET) to
`post_logout_redirect_uri`, landing on `GET /login/signed-out` (`signOutOidcController`),
which verifies the echoed `state` against `signOutState` (a mismatch is logged but never
blocks), clears any residual session, and redirects to the page the sign-out was asked to
return to, or home. See [sign-out-flow.mermaid](./sign-out-flow.mermaid).

`POST /auth/sign-out?redirectTo=<path>` keeps that path (validated with `getSafeRedirect`) in Yar as
`signedOutRedirectTo`, because `post_logout_redirect_uri` is pre-registered and cannot carry it. It is a
separate key from the sign-in's `redirectTo`, so a sign-out the user turns back from at Defra ID cannot send
their next sign-in to that page. The check email page returns the user to `/request-to-use/enter-address` this way;
that page needs a sign-in, so `redirectToSignIn` then sends them to Defra ID to sign in again. This has only been run
against the stub: whether a real sign-out also ends a GOV.UK One Login session, so that the user is offered a different
account, has not been checked.

The onboarding guide ([pages 22-23](./Technical%20onboarding%20guide%20for%20core%20service%20-%20Overview.pdf))
says `post_logout_redirect_uri` must match, exactly, a sign-out URL registered with Defra Customer Identity, separately from the
sign-in redirect URI, and that `id_token_hint` is required with it. If it is missing or does not match, or the `id_token_hint` is invalid,
Defra ID shows its list of Defra services instead of returning to the service. Each host the service runs on, `localhost:3000`
included, needs `<frontend base URL>/login/signed-out` registered; before that was done for the pre-prod Defra ID, the service sent
all three parameters with a valid, fresh id token and the user was left on Defra ID's "You have signed out" page.

If the `end_session_endpoint` can't be found (for example the discovery document is
unavailable), the handler logs the error and redirects to the start page. The user is then signed
out locally only, not from Defra ID.

## Sessions, tokens & cookies

- **Session store:** `server.app.sessionCache` (Catbox, segment `sessions`, 2h TTL — `AUTH_SESSION_TTL_HOURS` in `server.js`). Holds the
  full `userSession`: `{ sessionId (uuid), isAuthenticated, profile, token, refreshToken, idToken, signOutState, role, scope }`.
  `idToken` is the raw OIDC ID token, kept so it can be sent as the `id_token_hint` when signing out; `signOutState`
  is the `state` the sign-out forms send (unset in sessions made before it was added).
  `profile.organisation` is derived from the token by `getOrganisationFromToken`.
- **Yar cookie:** server-side backed (`maxCookieSize: 0`), `httpOnly`, `SameSite=Lax`. Stores only
  `sessionId`, plus transient `oauth_state`, `signOutState` and `redirectTo`. Default 4h TTL
  (`session.cookie.ttl`, env `SESSION_COOKIE_TTL`). The yar server-side store (`session.cache.ttl`,
  env `SESSION_CACHE_TTL`) also defaults to 4h: an hour longer than private beta access lasts, so
  a user's answers are still there when they are asked for their email address again.
- **Private beta access cookie:** `private-beta-access`, an opaque id for a cache entry with its
  own 3h TTL, restarted by every request. See [private-beta](../../private-beta/README.md).
- **Token expiry:** on every request that carries a session (the scheme runs on all routes in `try`
  mode) the access token is decoded and time-checked (60s skew). Tokens are **never refreshed**: an
  expired access token drops the session and the user signs in again.
- **Three clocks:** the Defra ID session lasts as long as the token response's `expires_in` claim,
  which Defra ID sets to 3600 (1 hour). The auth session store lasts 2 hours (`AUTH_SESSION_TTL_HOURS`)
  and the yar session that holds the journey answers 4 hours (the cache and cookie TTLs above). In
  practice the Defra ID token expires first, so a user returning after 1 hour is redirected to Defra ID
  sign-in and back to the page they were on (`redirectTo`); after 2 hours the auth session itself is
  gone too, with the same result; after 4 hours so are the journey answers. The first two are covered by
  `request-to-use/enter-address/session-expiry.test.js`. The 4-hour default of the yar session is
  asserted in `src/config/config.test.js`; no test expires the journey answers. On that return sign-in the request to use
  address survives when the same account signs in again and is cleared when
  another account does (`request-to-use/enter-address/account-change.test.js`).

## Switching organisation

`GET /auth/change-organisation` runs a normal sign-in with `forceReselection=true`. In the callback, the request to use `address`,
`signin.organisation` and `signin.actualUserType` and the validation flash are cleared (`signin.intendedUserType`
is kept) when the new token's `currentRelationshipId` differs from the previous sign-in's (while that session
is still cached) or from the relationship the address was entered under (`signin.relationshipId`, which
outlives the cached session). Choosing the same account clears nothing. The previous session is dropped
from the cache either way. This applies to every sign-in over an existing browser session, including the
return after a token has expired, not only to the organisation picker.

## Reference documents

Defra Customer Identity's own documents, kept here for when this page and the code do not answer a question:

- [Technical onboarding guide for core service - Overview](./Technical%20onboarding%20guide%20for%20core%20service%20-%20Overview.pdf): registration, the `/authorize` and `/token` parameters, token contents, and sign-out (pages 22-23).
- [Frequently Asked Questions](./Frequently%20Asked%20Questions.pdf): sessions and single sign-on, delegation, and where the user returns to after signing out of account management (question 8).

## Flow diagrams

- [Sign in flow](./sign-in-flow.mermaid)
- [Sign out flow](./sign-out-flow.mermaid)

## Config (`defraId.*`)

`baseUrl`, `wellKnownPath`, `clientId`, `clientSecret`, `serviceId`,
`scopes` (default `openid offline_access`), `cspRedirectHosts`
(`DEFRA_ID_REDIRECT_HOSTS`, the Defra ID hosts allowed in the CSP `form-action`). The OIDC discovery document is
fetched from `baseUrl + wellKnownPath`. Separately, the top-level `frontendBaseUrl`
(`FRONTEND_BASE_URL`) is this frontend's own browser-facing origin, used to build the OAuth
return URL (`/login/return`) and the post sign-out redirect (`/login/signed-out`). See
`frontend/src/config/config.js`.

---

## Test users

For real Defra ID sign-in on deployed non-prod environments (e.g. CDP test), use the accounts on the
[Test users (non-prod)](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6575620298) Confluence
page. Don't copy credentials into the repo.

---

## Local setup

Run the frontend via `tilt up` from the `nrf-solution` meta-repo — don't run it standalone. Sign
out from the service navigation, or directly: http://localhost:3000/auth/sign-out.

All local `DEFRA_ID_*` config lives in `compose.override.yml`, so you can switch between the real **pre-prod tenant** and the stub in one
place. Copy the `frontend` auth env vars from `compose.override.template.yml` into your
`compose.override.yml` in `nrf-solution`, replace the `DEFRA_ID_BASE_URL` placeholder with your
tenant's host, and fill in the blanks (`DEFRA_ID_CLIENT_ID`, `DEFRA_ID_CLIENT_SECRET`,
`DEFRA_ID_SERVICE_ID`, `DEFRA_ID_SCOPES`). Get secret values from another dev, or retrieve nrf-frontend test secrets via
the
[CDP terminal](https://portal.cdp-int.defra.cloud/documentation/how-to/terminal.md#are-my-service-secrets-available-from-the-terminal-);
non-secret values are in
[cdp-app-config](https://github.com/DEFRA/cdp-app-config/blob/main/services/nrf-frontend/test/nrf-frontend.env).
Note `DEFRA_ID_SCOPES` must be `openid,offline_access,<clientId>` so the access token works
against nrf-backend.

To use the offline `defra-id-stub` instead (no secrets needed), point the `DEFRA_ID_*` env at it
in `compose.override.yml` (the commented "Stub" block in `compose.override.template.yml`). The
base URL must be reachable from the browser as well as the container, hence the `.localhost` host:

```yaml
services:
  frontend:
    environment:
      DEFRA_ID_SERVICE_ID: service-test
      DEFRA_ID_CLIENT_ID: client-test
      DEFRA_ID_CLIENT_SECRET: test_value
      DEFRA_ID_BASE_URL: http://defra-id-stub.localhost:3200
      DEFRA_ID_WELL_KNOWN_PATH: /cdp-defra-id-stub/.well-known/openid-configuration
      DEFRA_ID_SCOPES: openid,offline_access
      DEFRA_ID_REDIRECT_HOSTS: http://defra-id-stub.localhost:3200
```
