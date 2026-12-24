# HTML coding guidelines

## Links

- Anchors in page content must carry the `govuk-link` class — a bare `<a href="...">` misses GOV.UK link styling (colour, focus state, visited state)
- Links that open in a new tab (`target="_blank"`) must also have `rel="noopener noreferrer"` and say "(opens in new tab)" in the link text
- Link hrefs to other pages in the service come from the view model (e.g. `href="{{ boundaryTypePath }}"`, populated from `routePath` imports), never hard-coded paths — see the Route paths rule in [javascript.md](./javascript.md)

## GTM / analytics

See the [analytics skill](../skills/analytics/SKILL.md) for gate conditions, custom event patterns, and testing conventions.

## Accessibility

### GOV.UK Frontend JS initialisation

GOV.UK Frontend components that require JavaScript (e.g. `NotificationBanner`, `Accordion`, `Tabs`) must have their JS module initialised on every page that renders them. The standard pattern is `initAll()` in the page's script bundle, or targeted `new ComponentName(el).init()` calls.

- A notification banner on a success/confirmation page that is not initialised will not receive `tabindex="-1"` from the JS module, so focus will not move to it after a PRG redirect — keyboard-only and screen-reader users will not know the action succeeded.

### Page titles, forms and legends

- Every page `<title>` must be unique across the service (WCAG 2.4.2). A page that shares its `<h1>` with another page (e.g. a request to use page that reuses a quote page's heading) needs its own title wording, set in its view model. When adding a page, grep the repo for its title.
- A form's validation failure redirect must end in `#` (`redirectToFormWithValidationErrors` does this). A fragment from the skip link (`#main-content`) survives the POST and redirect, and the browser's scroll-to-fragment then takes focus from the error summary. The server can't see the fragment, so the empty one is added every time. Any new failure redirect back to a form needs it too; forms need no `action`.
- A visually hidden `legend` must not repeat the page `<h1>` (screen readers announce the same text twice). Use the wording of the visible section heading above the field, and pass that text from the view model once so the heading and legend can't drift apart.

### Asynchronously loaded content

Any content that loads or updates asynchronously after the initial page render must be announced to screen-reader users. Use one of these patterns:

- Add `aria-live="polite"` (or `aria-live="assertive"` for urgent content) to the container element **before** the content loads — live regions only announce changes that occur after they are in the DOM.
- Alternatively, move focus to the container's heading or the updated region once the async operation completes.

A `role="region"` alone is not sufficient — it does not cause screen readers to announce dynamic content changes.

## GOV.UK design system components reference

- Render GOV.UK components with their Nunjucks macros, not raw HTML, including HTML held in JS strings.

### Tables

- Every `govukTable` has a `caption` (`govuk-visually-hidden` when a heading above already labels it).
