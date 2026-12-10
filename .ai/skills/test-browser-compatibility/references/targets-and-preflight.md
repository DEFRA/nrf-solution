# Targets and pre-flight

## Targets

| Target | Tool prefix | Engine | Approximates (ticket) | UA / viewport |
|---|---|---|---|---|
| `desktop-chrome` | `mcp__playwright__` | Chromium — system Chrome | Windows/macOS Chrome; ≈ Windows Edge | macOS Chrome UA (server flag) |
| `desktop-firefox` | `mcp__playwright-firefox__` | Gecko | Windows/macOS Firefox | Windows Firefox UA (server flag) |
| `desktop-webkit` | `mcp__playwright-webkit__` | WebKit | macOS Safari (engine-level) | macOS Safari UA (server flag) |
| `ios-safari` | `mcp__playwright-ios__` | WebKit + iPhone 17 device | iOS Safari (emulated) | device UA, 402×681, touch |
| `android-chrome` | `mcp__playwright-android__` | Chromium + Pixel 10 device | Android Chrome; ≈ Samsung Internet | device UA, 360×732, touch |

Run targets in this fixed order: `desktop-chrome` → `desktop-firefox` → `desktop-webkit` → `ios-safari` → `android-chrome`. One headed browser at a time — `browser_close` each target before starting the next.

## Pre-flight

1. **Verify all five servers' tools exist** in this session (e.g. `mcp__playwright-webkit__browser_navigate`). If any of the four browser-compat servers are missing, **stop** and tell the user: "This session doesn't have the browser-compat MCP servers. Exit and relaunch from the repo root with `claude --mcp-config .mcp-browser-compat.json`, then re-run this skill." If a server is present but fails to launch a browser with a missing-executable error, tell the user to run `npx -y -p @playwright/mcp@latest -- playwright install chromium firefox webkit` and relaunch. On Linux, WebKit additionally needs system libraries — if the WebKit servers fail with a missing-dependencies banner, the fix is `sudo apt-get install libevent-2.1-7t64 libavif16 libmanette-0.2-0`.
2. Invoke the `util-read-jira-ticket` skill with the ticket ID and extract the scenarios as a checklist (scenario 5 = journeys complete, scenario 6 = evidence recorded).
3. **Smoke every target**: for each server in order, `browser_navigate` to the base URL, confirm the start page loads (h1 present via `browser_evaluate`), record `navigator.userAgent`, `window.innerWidth × innerHeight` and `devicePixelRatio` for the report metadata, then `browser_close`. A target whose engine fails to launch is recorded as ⛔ BLOCKED (with the error) and skipped — continue with the rest.
4. On the persistent `playwright` (Chrome) server only, clear cookies via `browser_run_code_unsafe` (`page.context().clearCookies()`) **before** navigating to the start page. The four `--isolated` servers start with a fresh in-memory profile automatically.
