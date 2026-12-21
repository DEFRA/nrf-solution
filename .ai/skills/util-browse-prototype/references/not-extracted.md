# Content not extracted by the script

The extraction script covers the main GOV.UK Design System form and content components. The following patterns are **not** extracted and must be handled manually after running the skill:

| Pattern | What it looks like | How to represent it |
| --- | --- | --- |
| Summary list | `govuk-summary-list` — key/value pairs | Use the `Paragraphs` multi-line `Label: value` shape from the Figma mapping table |
| Inset text | `govuk-inset-text` | Use `{ style: "Paragraphs", text: "..." }` |
| Warning text | `govuk-warning-text` | Use `{ style: "Paragraphs", text: "..." }` |
| Table | `govuk-table` | Not representable in the JSON format — flag to user for manual handling |
| Details / accordion | `govuk-details`, `govuk-accordion` | Not extracted — flag to user |
| Notification banner | `govuk-notification-banner` | Use `{ style: "Paragraphs", text: "..." }` |
| Lists (`<ul>`, `<ol>`) | Bullet or numbered lists | Each list item as a separate `{ style: "Paragraphs", text: "..." }` block |
