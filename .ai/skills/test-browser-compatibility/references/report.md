# Report

Write `docs/browser-compatibility-results/YYYY-MM-DD-quote.md` (create the folder; today's date) containing:

1. **Run metadata** — date, base URL, ticket, and per-target actual `navigator.userAgent` / viewport / DPR from the smoke test.
2. **Target × step matrix** — rows = the 9 journey steps (+ `viewport-320` for desktop targets), columns = the 5 targets; cells ✅ PASS / ❌ FAIL / ⚠️ PARTIAL / ⛔ BLOCKED, with a notes column for engine-specific observations.
3. **Console & network errors** — per target, page + message.
4. **Layout findings** — per target (overflow, heading/title anomalies, rendering differences worth a human look).
5. **NRL references** — the reference issued per target (proof the journey completed).
6. **Caveats** (fixed text, include verbatim):
   - WebKit is Safari's rendering engine, not the Safari product — ITP, fixed-positioning and input-zoom behaviours of real Safari are not covered.
   - Edge and Samsung Internet are approximated by the Chromium targets (Edge is not installed on this machine; Samsung Internet has no Playwright build).
   - iPhone 17 / Pixel 10 are emulations on desktop Linux — not real touch hardware, keyboards, networks, or mobile-OS browser quirks.
   - iOS Chrome/Firefox and Android Firefox are not emulatable here.
   - Real Windows/macOS/iOS/Android browsers remain manual or BrowserStack testing (browserstack.com is on the Squid proxy allowlist).
7. **Production-readiness recommendation** (ticket scenario 6) — verdict `READY` / `READY WITH CONDITIONS` / `NOT READY`, what automation covered, the not-covered list to clear manually/BrowserStack before release, and one-paragraph justification.
8. **Defect log** — every FAIL row as an entry with severity. Raise Jira bugs with `.ai/skills/tools/jira/create-ticket.mjs` only when the user asks. Post the report to the ticket with `node .ai/skills/tools/jira/add-comment.mjs <ticket> -f <report path>` only when the user asks.

Finish by closing all five browsers (each server's `browser_close`) and summarising the verdict to the user with the report path.
