# Report format

A results table with one row per failed check, grouped by journey and page (and sub-step where relevant). List pages that passed cleanly in a brief line; detail every failure with the offending element and the rule it breaks. Write the results table to a markdown file and save to `docs/accessibility-check-results` folder.

**File naming:** `YYYY-MM-DD-<journey-name>.md` where `<journey-name>` is the journey's `#` heading lowercased, with parentheses and other punctuation stripped and spaces replaced by hyphens (e.g. `# Create a quote (drawn boundary)` → `YYYY-MM-DD-create-a-quote-drawn-boundary.md`). Use today's date.

<!-- Example row — replace with actual findings: -->

| Journey | Page | Sub-step | Check | Result | Notes |
| ------- | ---- | -------- | ----- | ------ | ----- |
| Create a quote (drawn boundary) | 2 Boundary type | 1 Submit with no option | Forms — error summary | ❌ Fail | summary link `href` `#type` doesn't match field `id` `boundary-type` |

