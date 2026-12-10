# Per-target journey

Walk the happy path of `docs/user-journeys/quote.md` (read it first; base URL on line 3). Steps, each producing one numbered screenshot:

1. `01-start` — Start page. Open "View cookies" → **reject analytics cookies** → save → go back.
2. `02-planning-type` — select "Full planning permission", continue.
3. `03-housing` — "Are you developing housing units?" → Yes, continue.
4. `04-units` — enter `10` in the residential-units field (target `#housingUnits` by ID — it has no spinbutton role), continue.
5. `05-boundary-type` — select "Draw on a map", continue.
6. `06-map` — draw-boundary page (recipe below).
7. `07-email` — enter `nrfjourneytests@gmail.com` (the address the journey-test suite uses; use another only if the user asks) and record it in the report, continue.
8. `08-check-your-answers` — screenshot the CYA table, then "Confirm and submit".
9. `09-confirmation` — assert the confirmation heading and the NRL reference; **record the reference** per target in the report.

On every page, in order:

- Confirm the expected page loaded (`browser_snapshot` on first visit; `browser_evaluate` for h1/title asserts).
- Full-page screenshot: `browser_take_screenshot` with explicit `filename` (resolved against the workspace root), `fullPage: true`, `type: png`, `scale: css` → `docs/browser-compatibility-results/YYYY-MM-DD-quote/<target>/NN-<page>.png` (today's date; numbered per the list above).
- Layout checks via `browser_evaluate`: no horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth + 1`); exactly one non-empty `<h1>`; non-empty `document.title`.
- Console errors via `browser_console_messages` (errors only) — log page + message. Also note failed 4xx/5xx requests from `browser_network_requests`.

**Desktop targets only**, after the journey: `browser_resize` to 320×768 and screenshot the start page and one form page as `10-viewport-320-<page>.png` (the 400%-zoom proxy from the accessibility checklist). The mobile targets' native 402/360-px screenshots are their narrow-viewport evidence.

## Map recipe (draw-boundary)

Use the keyboard-based drawing technique and selector table in [draw-boundary-map.md](../../references/draw-boundary-map.md) — many map buttons have zero bounding boxes and must be activated via `.evaluate(el => el.click())`, and map interactions must go through `browser_run_code_unsafe` so the full keyboard API is available. Essential sequence:

1. Wait ~2 s for the map to load.
2. `.evaluate` click Search → type "Aylsham" into the combobox → click the option matching `/^Aylsham(,|$)/i`.
3. Focus the Draw button → `Enter` → wait for the Cancel button (draw mode on).
4. Place 3 vertices: `Enter`, ~15× `ArrowRight` + `Enter`, ~15× `ArrowDown` + `Enter`. Wait for Done's `aria-disabled` to clear (add more vertices if not).
5. `.evaluate` click Done → wait for the boundary information panel.
6. `.evaluate` click "Save and continue" → `waitForURL(/\/quote\//, { waitUntil: 'commit' })` (lingering tile fetches hold the load event).
7. Before the map screenshot, wait ~10 s for tiles to render.

## Failure handling

If a step fails in a target: take an `NN-<page>-FAIL.png` screenshot, dump console + network errors, mark the step ❌ FAIL in the matrix, `browser_close` that target, and continue with the next target. One retry per failed tool call, then stop that target's journey. Never let one flaky target abort the whole run.

## Optional `full` mode

If the user passes `full` (or asks for the upload branch), additionally walk the upload journey per target: boundary type "Upload a file" → upload `journey-tests/test/fixtures/BnW_small_under_1_hectare.geojson` via `browser_file_upload` → the checking-file page auto-redirects with a fixed wait (`waitForTimeout(15000)` then read `page.url()` — see [draw-boundary-map.md](../../references/draw-boundary-map.md)) → preview map (same recipe) → continue to email → CYA → confirmation. Number these `10-upload-…` onward (before the 320-px checks).
