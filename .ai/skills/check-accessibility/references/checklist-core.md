# Checklist: every page

## All page types

- page title should be unique within the service & suffixed with service name. It should exactly match or describe the meaning of the h1 heading
- Images have alt text — descriptive for content images, `alt=""` for decorative ones; never omit the attribute. SVG icons used as buttons have an `aria-label`.
- Pages are usable at 400% zoom without horizontal scrolling on a 1280-px viewport. No fixed pixel widths on text containers. *Manual check:* resize the browser to 320 × 768 px (equivalent to 400% on a 1280-px screen) and look for horizontal overflow.

### Headings

- Every page has only one `<h1>` which matches the page's question or task.
- Heading levels are sequential — no jumping from `<h1>` straight to `<h3>`.
- Headings convey structure, not styling: never a bold or enlarged paragraph standing in for a heading.

### Keyboard navigation

- The focussed element has a yellow outline
- Tabbing moves focus through the page
- All links and form controls are operable with a keyboard
- There should be a link at the very top of the page allowing you to skip to the main content and jump past the top navigation

### Links
- Links have meaningful text — never `click here`, `read more`, `link`.
- For repeated links eg 'Change' in Check your answers pages, visually-hidden text should be used to make the link text unique on the page for screen readers, eg (`Change <span class="govuk-visually-hidden">boundary type</span>`).
- All links use `<a/>` tags
- Links that open in a new tab have text to indicate that
