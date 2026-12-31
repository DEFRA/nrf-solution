# Magic links — retrieve a saved quote

How a user gets back to a saved quote from an emailed magic link and continues
into the request to use journey. Covers NRF2-1256, the resend flow from the
link expired page (NRF2-1257) and the failed-email retry (NRF2-1258). For the
visual flows see [access-flow.md](access-flow.md).

## The link

`{frontEndBaseUrl}/request-to-use/retrieve/{reference}/{token}` — an `NRL-NNNNNN`
reference plus a 256-bit URL-safe token. Only the SHA-256 hash of the token is
stored (`quote_access_tokens.token_hash`); the raw token lives only in the email.
`buildRetrieveQuoteUrl` in the backend builds the link, and the frontend route is
`request-to-use/retrieve-quote`; the two must stay in step.

## Tokens

A token is **single-use** and lives for **24 hours** (`expires_at` defaults to
`now() + 24 hours`). Redemption is recorded in a separate `redeemed_at` column
(changelog 3.5): a used token keeps its original `expires_at`, and "spent" means
`redeemed_at IS NOT NULL OR expires_at <= now()`. There is no session tracking.

Issuing a token (`dbIssueQuoteAccessToken`) expires any still-live token for the
quote in the same statement, so only the latest link works. Three paths create a
token: the initial retrieve email (`sendRetrieveQuoteLink`), the resend endpoint
(below) and the failed-email retry worker, which re-sends with a fresh token.

## Backend endpoints

| Endpoint                                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /quotes/email-quote-link`         | Body `{ reference, email }`. Matches the quote owner's email ignoring case. On a match it issues a token, sends the retrieve your quote email and records a `retrieve_quote_link` notification, returning `{ matched: true }`. Otherwise `{ matched: false }` and nothing is sent. A match where Notify rejects the send still responds `{ matched: true }` (and is logged), because an error only on a match would reveal it; the failed send is recorded without a Notify id for the retry job to pick up |
| `POST /quotes/{reference}/redeem-token` | Body `{ token }`. Spends the token and responds `200 { accessStatus }` with `valid`, `invalid`, `expired` or `not_found`. The token is in the body so it stays out of access logs                                                                                                                                                                                                                                                                                                                         |
| `POST /quotes/{reference}/resend-link`  | Body `{ token }`: proof of prior possession of a **spent** link. On a match it issues a fresh 24 hour token, sends the retrieve your quote email and returns `{ matched: true, email }`. An unknown reference, unknown token or still-live token all return `{ matched: false }` identically                                                                                                                                                                                                               |
| `GET /quotes/{reference}`               | A plain read of the quote, or 404. It does not check or spend a token, so the caller must only read a quote after a successful redeem                                                                                                                                                                                                                                                                                                                                                                     |

Requiring both the reference and the email limits enumeration, but
`email-quote-link` does reveal whether a quote matched, because the user is sent
to a different page.

`redeem-token` reports `not_found` for an unknown reference and `invalid` for a
real reference with a wrong token. The frontend sends `expired` to the link
expired page (which offers a resend), or to the already committed page when the
quote has been committed to; `invalid` and `not_found` render the page not found
page, so a wrong token is indistinguishable from a nonexistent quote. `expired`
is only returned for a token issued for that quote, so the already committed
page does not reveal a commitment to anyone who was not sent a link.
The backend is only reachable from the frontend and admin frontend
with an API key.

### Redemption is atomic

Redemption is a single `UPDATE … SET redeemed_at = now() WHERE token_hash = $1
AND quote_id = $2 AND redeemed_at IS NULL AND expires_at > now() RETURNING`
(`redeem-quote-access-token.js`). On zero rows a follow-up `SELECT`
distinguishes `expired` (a row exists for the quote) from `invalid` (absent or
belongs to a different quote).

## Email

The retrieve your quote email uses its own Notify template
(`NOTIFY_TEMPLATE_ID_RETRIEVE_QUOTE`). The template passes the email through:
its subject line is `((subject))` and its body `((content))`, and the backend
builds the whole email, magic link and NRL reference resolved, in
`buildRetrieveQuoteEmailContent`. Its `email_type` is
`retrieve_quote_link`, recorded by the initial send, the resend endpoint and the
retry worker alike. Retrieve emails are retried by the failed email retry job
(off by default; `NOTIFY_SEND_RETRY_ENABLED`, every 5 minutes) but stay out of
the quote's headline email status.

## Frontend

### Requesting the email (enter your email address page)

The POST reads the saved NRL reference from the `retrieveQuote` session and calls
`POST /quotes/email-quote-link`.

- Match: the journey sessions are cleared, the submitted email is saved to
  `retrieveQuote` so the confirmation page can show it, and the user goes to the
  email confirmation page.
- No match: the answers are kept, the submitted email is saved so the back link
  from the dropout page re-shows it, and the user goes to the quote not matched
  page.
- Any other backend error shows the standard error page and is never treated as
  no match. A Notify rejection is not an error here: the backend still responds
  as matched, so it does not reveal the match.
- There is no rate limiting on this page yet. Because the match / no-match
  distinction is visible, scanning references and repeated sends to a confirmed
  pair need throttling; this is to be added as a separate ticket.
- The enter email page is only reachable with a saved NRL reference, so after a
  match the Back button goes to the start page.

### Opening the link (`request-to-use/retrieve-quote`)

`GET /request-to-use/retrieve/{reference}/{token}`:

1. A malformed reference or token renders the page not found page (404) without
   calling the backend — route validation fails before the handler runs.
2. A link previewer or scanner (`isPrefetchRequest`, matched on User-Agent) gets
   an empty 200 and the token is not spent. Safari sends no `Sec-Fetch-*`
   headers, so the check uses a list of known bots rather than their absence.
3. The token is redeemed with `redeemEmailQuoteLinkToken`. `invalid` and
   `not_found` render the page not found page (404).
4. On `valid` or `expired` the quote is read with the plain `GET`. If it has
   been committed to since the link was sent (`commitmentCertificateCreatedAt`
   is set), `startAlreadyCommittedSession` saves only the NRL reference and the
   user is redirected (302) to `/request-to-use/already-committed`. If the read
   fails, an `expired` link carries on to step 5, because the link expired page
   does not need the quote; a `valid` link shows the standard error page.
5. Otherwise `expired` redirects to `/request-to-use/link-expired`, which offers
   a resend (below). On `valid` the session is reset and seeded (below), and the
   user is redirected (302) to `/request-to-use/review-quote-details`. The token
   is not in any redirect URL.

### Requesting a new link (link expired page)

`/request-to-use/link-expired` is only reachable with the `expiredLinkSession`
the retrieve controller saves before redirecting there (`requireExpiredLink`
404s without it). Its POST calls `POST /quotes/{reference}/resend-link` with
the spent token. On `{ matched: true }` the session is cleared, the request to
use journey selected, the email saved and the user redirected to the email
confirmation page; on `{ matched: false }` it 404s.

### Session seeding

`seedSessionFromQuote` clears every journey key, the `manage` answer and any
validation flash, then writes:

- `manage`: `request-to-use`, so the request to use journey is selected after
  the reset.
- `quote`, through the quote cache helper so it is validated: `planningType`,
  `housingUnits`, `email` (from `email.address`), `boundaryEntryType` (from
  `boundary.userInputType`), `boundaryFilename` and `boundaryGeojson` (parsed
  from `boundary.geoJsonWgs84`). `isHousing` is `yes` because it is not stored
  and a saved quote only exists for housing. The geojson is written in a second
  step, because changing the entry type clears it.
- `requestToUse`: `{ nrlReference }`. The quote schema has no reference field.

From here the session is the source of truth. Nothing writes edits back to the
database.

### Session lifetime

The session cache and cookie TTLs (`SESSION_CACHE_TTL`, `SESSION_COOKIE_TTL`)
default to 24 hours so the user can carry on for 24 hours without using the link
again. This applies to the whole session, including the quote journey. Check the
CDP config does not override them.

## Notify templates

None of the templates holds any copy. Each has the subject line `((subject))`
and the body `((content))`, and the backend sends the whole email as Notify
Markdown.

The copy lives in the backend as one string per email, written in the notation
of the Notify template it replaced — the same Markdown and the same
`((placeholders))` — so it can be compared line for line with a Notify template
or the prototype. `fillEmailTemplate` fills the placeholders, and
`buildQuoteEmailContent`, `buildRetrieveQuoteEmailContent` and
`buildCommitmentCertificateEmailContent` supply the values. Template and code
therefore deploy together: change the copy in the template string and its test,
never in the Notify console. The console preview shows nothing for a
pass-through template; to see the email, send one from a running backend, or
render it with `get-template.mjs` (`.ai/skills/tools/notify/`).

No environment sets a template ID: every environment uses the `config.js`
defaults.

| Email                       | Template config                             | Content built by                         |
| --------------------------- | ------------------------------------------- | ---------------------------------------- |
| Retrieve your quote         | `NOTIFY_TEMPLATE_ID_RETRIEVE_QUOTE`         | `buildRetrieveQuoteEmailContent`         |
| Original quote              | `NOTIFY_TEMPLATE_ID_QUOTE`                  | `buildQuoteEmailContent`                 |
| Request to use confirmation | `NOTIFY_TEMPLATE_ID_COMMITMENT_CERTIFICATE` | `buildCommitmentCertificateEmailContent` |

## Original quote email

The original quote email (`quote_results`) is separate from the retrieve your
quote email. It links to
`{frontEndBaseUrl}/request-to-use/enter-nrl-reference?nrlReference={reference}`
(`buildRequestToUseLink`) with no token, written into the copy by
`buildQuoteEmailContent`. The retry job re-sends it the same way. Resending
reuses the `retrieve_quote_link` email type; the `resend_quote_link` type stays
unused in the database constraint.

## Request to use confirmation email

The request to use confirmation email (`commitment_certificate_link`) goes to
the email address of the Defra ID account that completed the request to use,
not to the quote's, when the request to use is submitted. That is the address
Check your answers showed, and the only account that can open the
certificate. Like the other two, it is retried by the failed email retry job
when Notify reports a `temporary-failure` or `technical-failure`, never on a
`permanent-failure`. A retry rebuilds the email from the levy its request to
use committed to, which the quote's current calculation rows hold, and sends
it to the same account's address as it is stored then, with the Notify
reference `{reference}-retry-{n}`. A quote committed before request to use
details were recorded has no such account, so its email is not re-sent. Like
the retrieve email, it stays out of the quote's headline email status.

## Deferred

- **Scheduled cleanup** of old token rows (NRF2-814, won't-do for now).
