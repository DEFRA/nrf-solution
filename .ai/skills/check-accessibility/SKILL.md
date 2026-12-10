---
name: check-accessibility
description: Run the service's accessibility checklist over a user-journeys file or a single page in the browser, and write a dated results report.
allowed-tools: Bash, Read, playwright_browser_navigate, playwright_browser_navigate_back, playwright_browser_snapshot, playwright_browser_evaluate, playwright_browser_run_code_unsafe, playwright_browser_click, playwright_browser_type, playwright_browser_fill_form, playwright_browser_press_key, playwright_browser_wait_for, playwright_browser_close, playwright_browser_console_messages, playwright_browser_network_requests, playwright_browser_take_screenshot, mcp__playwright__browser_navigate, mcp__playwright__browser_navigate_back, mcp__playwright__browser_snapshot, mcp__playwright__browser_evaluate, mcp__playwright__browser_run_code_unsafe, mcp__playwright__browser_click, mcp__playwright__browser_type, mcp__playwright__browser_fill_form, mcp__playwright__browser_press_key, mcp__playwright__browser_wait_for, mcp__playwright__browser_close, mcp__playwright__browser_console_messages, mcp__playwright__browser_network_requests, mcp__playwright__browser_take_screenshot
---

# Check accessibility

## Parameters

`args` is a path to a **journeys markdown file** (by default use docs/user-journeys/quote.md), or a single URL to a page to test.

Each numbered step within a journey is a separate page.

For each page, if there are specified sub-steps then execute each step and check the accessibility of the resulting page state. After the last step, continue to the next page.
If a page has "- skip" then just click through it and don't check accessibility

> **Setup:** when testing deployed environments (e.g. `*.cdp-int.defra.cloud`), add a real-browser `--user-agent` to your Playwright MCP server args in `~/.claude.json` — otherwise the bot filter serves blank pages to Playwright's headless UA. See `../references/browser-environments.md` for the exact value.

## Flow

If `args` is a single URL rather than a journeys file: navigate to it, run the checklist once (no sub-steps), and save the report to `docs/accessibility-check-results/YYYY-MM-DD-single-page.md`. Skip the numbered steps below.

1. Read the journeys file from `args`.
2. For each journey:
   - Navigate to the journey's URL with `mcp__playwright__browser_navigate`.
   - For each page in order:
     - Confirm the expected page loaded via `mcp__playwright__browser_snapshot`.
     - Run the accessibility checklist (see Checklist below) on the page. Prefer `mcp__playwright__browser_evaluate` for precise assertions; use `mcp__playwright__browser_snapshot` to discover unknown selectors.
     - If the page has sub-steps, perform each one in order and re-run the checklist on the resulting page state after each.
     - After the last sub-step, continue to the next page.
3. After all journeys, close the browser with `mcp__playwright__browser_close`.

If a sub-step can't be performed or a page doesn't load, record the failure and stop that journey — do not retry silently. Report the exact error. Continue with the next journey.

## Checklist

Read [checklist-core.md](references/checklist-core.md) for every page. Then read, only if the page has one:

- a form or validation errors: [checklist-forms.md](references/checklist-forms.md) (to trigger validation, submit with nothing selected or entered, then assess the reloaded page)
- a `<table>`: [checklist-tables.md](references/checklist-tables.md)
- a map: [checklist-map.md](references/checklist-map.md)

Read each checklist once per run, not per page. Browser rules: [browser-rules.md](../references/browser-rules.md).

## Output

Write one markdown results file per journey to `docs/accessibility-check-results/`, as described in [report-format.md](references/report-format.md). Read it before writing the first row.
