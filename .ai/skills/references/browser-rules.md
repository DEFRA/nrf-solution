# Browser rules (all skills that drive the browser)

- Use **only the Playwright MCP tools** (`mcp__playwright*__browser_*`, which includes the per-browser servers such as `mcp__playwright-firefox__`). Never use Chrome DevTools MCP tools.
- Do browser work in a session that has the Playwright tools. If a call fails with "no such tool", stop and tell the user.
- Cookies are HttpOnly, so they can't be inspected or cleared from page JS. All form POSTs are CSRF-protected: never POST via `fetch`.
- To clear all cookies, including HttpOnly ones, via `mcp__playwright__browser_run_code_unsafe`:

  ```js
  ;async (page) => {
    await page.context().clearCookies()
    return 'cookies cleared'
  }
  ```

  Never clear cookies mid-journey: it invalidates the CSRF token and later POSTs return 403.
- Move between pages by clicking links and submitting forms, as a user would. Jumping to a later page's URL leaves the session without the answers a real user would have, so the failures aren't valid. Navigate directly only to start a journey or reset state.
- Prefer `browser_evaluate` for precise assertions; use `browser_snapshot` to discover unknown selectors.
- Deployed environments (`*.cdp-int.defra.cloud`) need a real-browser user agent and sign-in handling: see [browser-environments.md](./browser-environments.md).
- Retry a failed browser tool call once. Each skill says what to do if it fails again (stop, wait for the user, or move on to the next journey or target).
- Map pages and file upload have known quirks: see [draw-boundary-map.md](./draw-boundary-map.md) before driving them.
