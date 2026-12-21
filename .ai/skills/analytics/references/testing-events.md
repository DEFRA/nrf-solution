# Testing a custom event

Every test that expects a GTM event to be pushed needs three things: GTM enabled, analytics
cookies accepted, and the data condition met. Follow this pattern:

```js
import { config } from '../../../config/config.js'
import { submitForm } from '../../../test-utils/submit-form.js'
import { COOKIE_ROUTE } from '../../cookies/helpers/constants.js'
import { within } from '@testing-library/dom'

describe('GTM my-event', () => {
  const TEST_GTM_ID = 'GTM-TEST123'

  beforeEach(() => {
    config.set('gtmId', TEST_GTM_ID)
  })

  afterEach(() => {
    config.set('gtmId', null)
  })

  it('pushes the event with the expected fields', async () => {
    // 1. Prime the session (page-specific setup)
    const sessionCookie = await withValidQuoteSession(getServer(), ...)

    // 2. Accept analytics cookies — this sets cookie_preferences in the cookie jar
    const { cookie: cookiePreferences } = await submitForm({
      requestUrl: COOKIE_ROUTE,
      server: getServer(),
      formData: { analytics: 'yes', source: 'page' },
      cookie: sessionCookie
    })

    // 3. Load the page using the merged cookie
    const document = await loadPage({
      requestUrl: routePath,
      server: getServer(),
      cookie: cookiePreferences
    })

    // 4. Assert on the script content
    const { getByTestId } = within(document.documentElement)
    const script = getByTestId('gtm-my-event')
    expect(script.textContent).toContain("event: 'my_event_name'")
    expect(script.textContent).toContain('my_field: "expected_value"')
  })

  it('does not push when analytics/GTM is disabled', async () => {
    config.set('gtmId', null)
    const cookie = await withValidQuoteSession(getServer(), ...)
    const document = await loadPage({ requestUrl: routePath, server: getServer(), cookie })

    const { queryByTestId } = within(document.documentElement)
    expect(queryByTestId('gtm-my-event')).toBeNull()
  })
})
```

**Key points:**

- Name the cookie returned from the `COOKIE_ROUTE` step `cookiePreferences` — it carries
  the `cookie_preferences` cookie that satisfies the `areAnalyticsCookiesAccepted` gate.
- The "disabled" test should set `gtmId` to `null` and skip the `COOKIE_ROUTE` step — no
  need to accept cookies when GTM is off.
- To assert ordering (event fires after GTM init snippet), collect `script[data-testid]`
  elements and compare their index positions:

  ```js
  const scriptTestIds = Array.from(document.querySelectorAll('script[data-testid]'))
    .map((s) => s.getAttribute('data-testid'))
  expect(scriptTestIds.indexOf('gtm-my-event')).toBeGreaterThan(
    scriptTestIds.indexOf('gtm-head')
  )
  ```
