# Driving the draw-boundary map and upload pages

Many map buttons have zero bounding-box dimensions and **must be activated via `.evaluate(el => el.click())`** — Playwright's standard `locator.click()` times out on them. Use `keyboard.press` for arrow keys and Enter once focus is on the map.

**Selector reference:**

| Interaction | How to target |
|---|---|
| Open search panel | `getByRole('button', { name: 'Search', exact: true })` → `.evaluate(el => el.click())` |
| Search input | `getByRole('combobox', { name: 'Search' })` → `pressSequentially(query)` |
| Select a search result | `getByRole('option', { name: /^Aylsham(,|$)/i }).first()` → wait for visible → `.click()` |
| Key panel | `getByRole('button', { name: 'Key', exact: true })` |
| Open map styles panel | `getByRole('button', { name: 'Styles', exact: true })` → `.evaluate(el => el.click())`; panel opens as a drawer |
| Select a map style | Within the styles panel: `getByRole('button', { name: 'Satellite' })` (or the style name) → `.evaluate(el => el.click())` |
| Start drawing | `getByRole('button', { name: 'Draw', exact: true })` → `.focus()` → `keyboard.press('Enter')`; wait for Cancel button to confirm drawing mode |
| Place a vertex | `keyboard.press('Enter')` |
| Pan between vertices | Arrow keys (~15 presses between points) |
| Done button | `getByRole('button', { name: 'Done' }).and(locator(':not([aria-disabled="true"])'))` — `aria-disabled="true"` until ≥3 distinct spaced vertices |
| Open Draw tools menu | `getByRole('button', { name: 'Draw tools', exact: true })` → `.evaluate(el => el.click())`; opens a popup menu with Draw polygon / Edit feature / Delete feature |
| Edit feature | After opening Draw tools: `getByRole('menuitem', { name: 'Edit feature' })` → `.evaluate(el => el.click())`; `aria-disabled` until a shape exists; wait for Cancel to confirm edit mode |
| Delete feature | After opening Draw tools: `getByRole('menuitem', { name: 'Delete feature' })` → `.evaluate(el => el.click())`; `aria-disabled` until a shape exists |
| Save and continue (map/file-preview) | `.evaluate(el => el.click())` then `waitForURL(/\/quote\/.../, { waitUntil: 'commit' })` — `locator.click()` times out here because lingering tile fetches hold the load event |
| Back (map page only) | `getByRole('button', { name: 'Back' })` — this is a `<button>`, not a link |
| Back (all other pages) | `getByRole('link', { name: 'Back', exact: true })` — `exact: true` avoids matching "give your feedback" in the phase banner |

## Sequence for a full draw-boundary test


1. **Wait for map to load** — after navigating to the page, wait ~2 s before interacting.
2. **Search** — `.evaluate` click Search button; type into the combobox; wait for results; click the matching option. Confirm the map has panned.
3. **Change map style (optional)** — `.evaluate` click Styles button; then `.evaluate` click the style option (e.g. Satellite).
4. **Enter draw mode** — `.focus()` the Draw button, then `keyboard.press('Enter')`. Confirm Cancel button is present before proceeding.
5. **Draw a triangle** — `keyboard.press('Enter')` for first vertex; ~15 ArrowRight presses then Enter for second; ~15 ArrowDown presses then Enter for third. Wait for `aria-disabled` to be removed from Done.
6. **Click Done** — `.evaluate` click Done. Boundary information panel should appear.
7. **Edit feature (optional)** — `.evaluate` click Draw tools, then Edit feature. Move a vertex with arrow keys, then Done. Boundary info should update.
8. **Delete feature (optional)** — `.evaluate` click Draw tools, then Delete feature. Boundary info panel should clear.
9. **Save and continue** — `.evaluate` click the button; `waitForURL` with `{ waitUntil: 'commit' }`.

## checking-file auto-redirect

The checking-file page polls the server and redirects client-side. `waitForURL` and `waitForFunction` both time out even though the redirect succeeds. After clicking Continue on the upload page, use a fixed wait then read `page.url()` directly:

```js
await page.getByRole('button', { name: 'Continue' }).click()
await page.waitForTimeout(500) // let checking-file appear
await page.waitForTimeout(15000) // allow scan + redirect to complete
const url = page.url() // verify expected destination
```

## Housing units input

The unit-number input does not carry a `spinbutton` ARIA role. Target it by ID: `page.locator('#housingUnits')`.

