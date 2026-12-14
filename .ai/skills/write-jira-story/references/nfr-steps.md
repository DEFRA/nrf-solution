# Non-functional requirements

Every ticket must include an `h2. Non-functional requirements` section, separate from the acceptance criteria.

Use the mapping in [non-functional requirements](../../../../docs/ai/non-functional-requirements.md).

Steps:

1. Work from the cached category list above — do **not** fetch the guidance index or child pages on every run. The category name is enough to judge relevance in almost every case (Accessibility and Security are self-explanatory for a page with form input). Never list Browser & device compatibility or Page load performance, even if the guidance index shows them.
2. For each category, decide whether it applies given the specifics of the feature spec. Skip a category only when it clearly doesn't apply. Briefly note any category you deliberately excluded so the user can push back.
3. If a category name is genuinely ambiguous for the ticket in front of you, fetch that one child page via `util-read-confluence-page` to read the guidance — but do not paste the guidance into the ticket.
4. In the ticket's `h2. Non-functional requirements` section, list each applicable category as a bullet linking to its Confluence page. Use Jira wiki-markup link syntax, e.g. `* [+Accessibility+|https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6538166273/Page-level+accessibility+guidance]`.
5. Append any NFRs listed in the spec's own NFRs section as additional bullets. Spec-listed NFRs are additive — they extend the guidance baseline, they don't override it. Include the spec's wording as text (there is no guidance-page link to reference).
6. List **all** relevant NFRs explicitly in the ticket. Don't skip any on the assumption that "the team always does this" — being explicit is the whole point.
