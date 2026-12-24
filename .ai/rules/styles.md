# Styling guidelines

## Use GOV.UK SASS helpers

- Use `govuk-heading-*` and `govuk-body-*` classes, not hand-rolled font sizes.
- Spacing with `govuk-spacing()` or override classes, colours with `govuk-colour()`, in SCSS and in markup (no hex in SVG `fill` or `style`).
- Breakpoints with `govuk:media-query(tablet)`, not pixel media queries.
