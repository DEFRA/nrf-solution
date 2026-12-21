---
name: analytics
description: >
  Architecture and conventions for Google Tag Manager analytics in nrf-frontend.
  Read before editing or reviewing any GTM dataLayer push, analytics gate condition,
  cookie consent handling, or custom event in a Nunjucks template or server-side
  JavaScript file.
---

## Overview

Analytics in nrf-frontend uses Google Tag Manager (GTM). The server renders GTM
snippets into the page HTML when the user has accepted analytics cookies. Custom
events are pushed to `window.dataLayer` — either from Nunjucks templates (for
server-driven flows like file upload) or from client-side JavaScript (for interactive
flows like the map draw tool).

---

## File map

| Concern | File |
|---|---|
| Template variables (`analyticsEnabled`, `gtmId`, `areAnalyticsCookiesAccepted`) | `frontend/src/config/nunjucks/context/context.js` |
| GTM head/body snippets, cookie-clear script, analytics-disabled banner | `frontend/src/server/common/templates/layouts/page.njk` |
| GTM head snippet partial | `frontend/src/server/common/templates/partials/google-tag-manager-head.njk` |
| GTM body snippet partial | `frontend/src/server/common/templates/partials/google-tag-manager-body.njk` |
| Upload validation custom event partial (shared by file-preview and checking-file) | `frontend/src/server/common/templates/partials/gtm-upload-result.njk` |
| Cookie consent helpers (`areAnalyticsCookiesAccepted`, `setCookiePreferences`) | `frontend/src/server/cookies/helpers/cookie-service.js` |
| Cookie route constant (`COOKIE_ROUTE`) and cookie name (`COOKIE_NAME_PREFERENCES`) | `frontend/src/server/cookies/helpers/constants.js` |
| Client-side push for the map draw flow | `frontend/src/client/javascripts/map/draw/helpers/boundary-info.js` → `pushBoundaryValidationEvent()` |

---

## Template variables

Three variables are available in every Nunjucks template via `context.js`:

- **`analyticsEnabled`** — `true` unless the request is on an internal route (`ANALYTICS_INTERNAL_ROUTE`) or `isAnalyticsDisabled` is set in config. Admin-controlled.
- **`gtmId`** — GTM container ID from config; `null` in non-production environments unless explicitly set.
- **`areAnalyticsCookiesAccepted`** — `true` when the user has accepted analytics cookies via the cookie consent banner. User-controlled.

These are distinct concepts. Do not fold `areAnalyticsCookiesAccepted` into `analyticsEnabled`
server-side: `{% if not areAnalyticsCookiesAccepted %}` is used separately to render the
GA cookie-clear script (to revoke consent when the user withdraws it).

---

## Gate condition

Every GTM-related block in a Nunjucks template must be gated on all three variables:

```njk
{% if analyticsEnabled and gtmId and areAnalyticsCookiesAccepted %}
  {# GTM scripts or dataLayer.push() here #}
{% endif %}
```

Custom event scripts additionally gate on a data condition, e.g.:

```njk
{% if analyticsEnabled and gtmId and areAnalyticsCookiesAccepted and uploadStatus %}
```

---

## Adding or testing a custom event

- **Adding, editing or reviewing** a custom event in a page template: read [add-event.md](references/add-event.md).
- **Writing or reviewing a test** for a GTM event: read [testing-events.md](references/testing-events.md). Every test that expects an event to be pushed needs GTM enabled, analytics cookies accepted and the data condition met.
