# Acceptance criteria and scenarios

The prefix forms, "Rules for every AC" (titles in italics, no copied content strings, one behaviour, names where a tester sees the result, external links) and the scenario order per page type are in [jira-story-structure.md](../../../../docs/ai/jira-story-structure.md). Apply them. Writer-specific additions:

- One numbered item per scenario: `# *<Prefix>:* <one sentence>.`. Only the ACs are numbered; NFRs stay as bullets. The sentence doesn't repeat the prefix. Examples:
  - `*Next page (if Yes selected):* _Page title_`: no need to say "choosing yes and continuing takes the user to".
  - `*Form validation (missing value):*`, `*Form validation (invalid format):*`, `*Form validation (<other validation>):*` (e.g. `(too long)`): always name the validation in brackets, one prefix per error type.
  - `*Back link:*`, `*Learn more link:*`: name the link only; the sentence gives the destination (and target, e.g. new tab). Link wording itself is covered by the page content scenario.
- Titles are the h1 exactly as in the prototype, never spec wording. Routes live in Page URLs only.
- All external URLs open in a new tab: say so in the AC, and flag it in your report if the prototype link doesn't do so.
- No blank "valid": say what valid means if it matters.
- Don't write ACs for behaviour that belongs to a different page or ticket. For a back link the AC is only the destination; what the destination then shows (e.g. restoring a saved answer) is out of scope.
- A link whose prototype href is `#` (a placeholder) still gets its AC, in the normal position for its type. Say the destination is not yet defined, e.g. `*Learn more link:* Not yet defined: the link currently goes nowhere (placeholder `#` in the prototype).` Don't invent a destination. List each as an open question in your report.
- Include a prototype link in an AC wherever a tester needs to see the content (page content, error states). Destination pages don't need one just to be navigated to. Never add prototype links to Page URLs.
- Use one term consistently for each domain concept, matching the prototype.

## Scenarios by page type

### Scenarios for a new question page

In this order, skipping any that don't apply:

1. **Page content** - heading and content match the [prototype](URL).
2. **Back link** - destination page, one AC per distinct entry point if it varies (name the entry point in the prefix, e.g. `Back link (from X)`).
3. **Content links** - one AC per link in the page body, in page order.
4. **Next page** - one AC per distinct outcome: `*Next page (if <option> selected):*` for radios or conditional routing, plain `*Next page:*` if there is only one.
5. **Form validation (<type>)** - one AC per reachable error state, linking the prototype error state. For a text input, `(missing value)` uses `?preview=1&error=1` and `(invalid format)` uses `?preview=1&error=format`. Load the `error=format` variant of the error URL; if it shows the same message as `error=1` (or falls back to the generic error), don't add the invalid format AC (see Exploring the prototype). Wording for invalid format: `Submitting a value that is not in the expected format shows the error summary in the [prototype]`, naming the format if the prototype shows it.
6. **Show saved selection** - include for every question page, since nearly all question pages remember the answer. Standard wording: `*Show saved selection:* Returning to the page shows the option the user previously saved.` (for checkboxes, "the options"; for a text input, "the value"). Don't say how it is stored (session, database); that is an implementation detail. Omit only if you know the page deliberately doesn't restore answers.

### Scenarios for a new content page

Only these, in this order: **Page content**, **Back link** (as for a question page), **Content links**, **Next page** (the Continue destination; plain `*Next page:*`). No validation or saved selection.

### Scenarios for a new check your answers page

Only these, in this order:

1. **Page content** - heading and summary list match the [prototype](URL).
2. **Back link** - as for a question page.
3. **Change links** - one AC per summary row, in page order: `*Change link (<row label>):*` takes the user to the page for that answer. The row label identifies the row, and the destination page is named by title in italics. Where the destination is a page with its own story, the AC is only that the link goes there; what that page then shows or does is out of scope. Open each link in the prototype to capture the h1.
4. **Content links**
5. **Next page** - the submit or Continue destination. Include a validation scenario only if the prototype has a reachable error state.

No saved selection (the page has no input of its own). Do not describe what each answer row displays beyond the Page content scenario.

### Scenarios for a new dropout page

Only these, in this order: **Page content**, **Back link** (as for a question page), **Content links**. No next page, validation or saved selection. Do not add a scenario for the absence of a Continue button or form.

### Scenarios for a new confirmation page

Only these, in this order:

1. **Page content**
2. **Entry point (from X)** - one AC per page whose form submission leads here: submitting valid details on _X_ takes the user to this page. Capture each from the prototype by submitting the previous page.
3. **Browser back** - the page has no back link, so no back link scenario. The redirect destination can't be inferred from a prototype, so take it from the user; if not supplied, list it as an open question in your report rather than guessing. Name an in-application destination by its page title; state an external destination as the full link.
4. **Content links**

No next page, validation, back link or saved selection.

### Altered pages

For an altered page, include only the scenarios that the change affects.
