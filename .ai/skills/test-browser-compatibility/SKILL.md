---
name: test-browser-compatibility
description: Run the quote journey across five Playwright MCP browser targets (desktop Chrome/Firefox/WebKit, iOS Safari and Android Chrome emulation), capture per-target evidence, and write a compatibility report with a production-readiness recommendation.
allowed-tools: Bash, Read, mcp__playwright__browser_navigate, mcp__playwright__browser_find, mcp__playwright__browser_navigate_back, mcp__playwright__browser_snapshot, mcp__playwright__browser_evaluate, mcp__playwright__browser_run_code_unsafe, mcp__playwright__browser_click, mcp__playwright__browser_type, mcp__playwright__browser_fill_form, mcp__playwright__browser_press_key, mcp__playwright__browser_wait_for, mcp__playwright__browser_close, mcp__playwright__browser_console_messages, mcp__playwright__browser_network_requests, mcp__playwright__browser_take_screenshot, mcp__playwright__browser_resize, mcp__playwright__browser_file_upload, mcp__playwright__browser_find, mcp__playwright-firefox__browser_navigate, mcp__playwright-firefox__browser_find, mcp__playwright-firefox__browser_navigate_back, mcp__playwright-firefox__browser_snapshot, mcp__playwright-firefox__browser_evaluate, mcp__playwright-firefox__browser_run_code_unsafe, mcp__playwright-firefox__browser_click, mcp__playwright-firefox__browser_type, mcp__playwright-firefox__browser_fill_form, mcp__playwright-firefox__browser_press_key, mcp__playwright-firefox__browser_wait_for, mcp__playwright-firefox__browser_close, mcp__playwright-firefox__browser_console_messages, mcp__playwright-firefox__browser_network_requests, mcp__playwright-firefox__browser_take_screenshot, mcp__playwright-firefox__browser_resize, mcp__playwright-firefox__browser_file_upload, mcp__playwright-firefox__browser_find, mcp__playwright-webkit__browser_navigate, mcp__playwright-webkit__browser_find, mcp__playwright-webkit__browser_navigate_back, mcp__playwright-webkit__browser_snapshot, mcp__playwright-webkit__browser_evaluate, mcp__playwright-webkit__browser_run_code_unsafe, mcp__playwright-webkit__browser_click, mcp__playwright-webkit__browser_type, mcp__playwright-webkit__browser_fill_form, mcp__playwright-webkit__browser_press_key, mcp__playwright-webkit__browser_wait_for, mcp__playwright-webkit__browser_close, mcp__playwright-webkit__browser_console_messages, mcp__playwright-webkit__browser_network_requests, mcp__playwright-webkit__browser_take_screenshot, mcp__playwright-webkit__browser_resize, mcp__playwright-webkit__browser_file_upload, mcp__playwright-webkit__browser_find, mcp__playwright-ios__browser_navigate, mcp__playwright-ios__browser_find, mcp__playwright-ios__browser_navigate_back, mcp__playwright-ios__browser_snapshot, mcp__playwright-ios__browser_evaluate, mcp__playwright-ios__browser_run_code_unsafe, mcp__playwright-ios__browser_click, mcp__playwright-ios__browser_type, mcp__playwright-ios__browser_fill_form, mcp__playwright-ios__browser_press_key, mcp__playwright-ios__browser_wait_for, mcp__playwright-ios__browser_close, mcp__playwright-ios__browser_console_messages, mcp__playwright-ios__browser_network_requests, mcp__playwright-ios__browser_take_screenshot, mcp__playwright-ios__browser_resize, mcp__playwright-ios__browser_file_upload, mcp__playwright-ios__browser_find, mcp__playwright-android__browser_navigate, mcp__playwright-android__browser_find, mcp__playwright-android__browser_navigate_back, mcp__playwright-android__browser_snapshot, mcp__playwright-android__browser_evaluate, mcp__playwright-android__browser_run_code_unsafe, mcp__playwright-android__browser_click, mcp__playwright-android__browser_type, mcp__playwright-android__browser_fill_form, mcp__playwright-android__browser_press_key, mcp__playwright-android__browser_wait_for, mcp__playwright-android__browser_close, mcp__playwright-android__browser_console_messages, mcp__playwright-android__browser_network_requests, mcp__playwright-android__browser_take_screenshot, mcp__playwright-android__browser_resize, mcp__playwright-android__browser_file_upload, mcp__playwright-android__browser_find
---

# Browser compatibility testing

Run the quote journey across five browser targets via the Playwright MCP servers, capture per-target evidence screenshots, and write a compatibility report with a production-readiness recommendation.

## Session requirement

This skill needs five Playwright MCP servers. The `playwright` (Chrome) server comes from `.mcp.json`; the other four come from `.mcp-browser-compat.json`, which is **not loaded in normal sessions**. Start the session from the repo root with:

```
claude --mcp-config .mcp-browser-compat.json
```

The flag merges both config files, so all five servers are available.

## Parameters

`args` is a space-separated string: `<ticket> <url>`

- First token: Jira ticket number. Default `NRF2-1095`.
- Remainder: base URL. Default `http://localhost:3000/`.

The stack must already be up (tilt / docker compose) — never start the app. If the base URL refuses to connect, stop and tell the user to bring the stack up.

## Rules

Follow [browser-rules.md](../references/browser-rules.md), plus:

- Verify from the browser alone; don't read app source. If a check can't be observed in-browser, mark it "code-verified" and say what was looked up.
- Never clear cookies mid-journey on any target (it invalidates the CSRF token and the boundary validation returns 403). The one exception is the pre-flight clear on the persistent Chrome server.

## Flow

1. Read [targets-and-preflight.md](references/targets-and-preflight.md) and run the pre-flight. Run targets in the order it gives, closing each browser before starting the next.
2. Per target, read [journey.md](references/journey.md) (once) and walk the journey, taking the evidence it specifies.
3. Read [report.md](references/report.md) and write the report. Close all five browsers and summarise the verdict to the user with the report path.
