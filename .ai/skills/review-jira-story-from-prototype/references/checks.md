# Checks A–F

Collect all findings before reporting.

## Check A - Structure

The description, in this order, has:

1. `*As a*` / `*I want*` / `*So that*` lines, with the user a housing developer.
2. `*Page type*:` directly below, matching the scenarios present (see Check C). An optional `*Feature specification*:` line may follow it, above Acceptance criteria, or be the final line; accept either position.
3. `h2. Acceptance criteria` with a numbered list (`#`), one `# *<Prefix>:* <sentence>` per scenario. Flag bullets (`*`) used for the ACs themselves, but accept a short nested bullet list of assertions under a numbered AC (for example one AC per user type) when each bullet is one testable assertion; don't flag it as a structure or prefix blocker.
4. `h2. Page URLs`, always present: a two-column table (page title, URL) whose first row is this page.
5. `h2. Out of scope` only if it has content.
6. `h2. Non-functional requirements` with at least one bullet.
7. `h2. Testing notes` only if needed, as bullets, after the NFRs. Apply the Testing notes rules in [ac-testability.md](../../../../docs/ai/ac-testability.md).

A separate "Pages in the prototype" section (or any list of prototype links outside the ACs) is not allowed. Flag it with "Suggest: move each link into the AC it supports (Page content, or the Form validation error state), then delete the section", and include that move in the Step 4 fix offer: for variants, put each link in the AC for that user type or variant.

Flag anything missing, out of order, or present but not allowed: Given/When/Then, `h3. Scenario` headings, Notes, Context, a "Generated from" line, a separate Prototype line, a prototype column in Page URLs.

Also flag Markdown that leaked into the Jira description: `**bold**`, `[text](url)`, `## Heading`, `- bullet`, or a table not written with `||` headers.

Every Jira ticket key in the description must be a Jira link, appear once, and differ from the ticket being reviewed. Each Out of scope item that another ticket owns must name that ticket's key.

## Check B - AC wording

For each AC:

1. The bold prefix is one of the forms in the AC prefixes table in [jira-story-structure.md](../../../../docs/ai/jira-story-structure.md), spelled exactly (e.g. `Form validation (missing value)`, `Back link (from X)`, `Next page (if <option> selected)`, content links ending ` link`). Flag any other spelling, since the journey page builder parses these. The sentence doesn't repeat the prefix.
2. Validation prefixes name the validation in brackets, using a distinct prefix per error type (`(missing value)`, `(invalid format)`, or another named validation such as `(too long)`). A descriptive name for the empty-submission case (e.g. `(checkbox not ticked)`, `(no option selected)`) is equivalent to `(missing value)`; don't flag it. Flag an `(invalid format)` AC that describes a length or range error.
3. Apply "Rules for every AC" in [jira-story-structure.md](../../../../docs/ai/jira-story-structure.md): one behaviour per AC (no "or" joining pages or outcomes, no slashes in place of a word, no ambiguous "it"); other pages named by title in italics, never by route or URL; no copied content strings; each AC names where a tester sees the result; external destinations are a full link that opens in a new tab and are not in Page URLs. Also flag:
   - a page title that doesn't match a Page URLs row title exactly: suggest the best-guess row title in italics (the fix offer applies it);
   - any application path (e.g. `/request-to-use/...`) in an AC; full external links are allowed;
   - unfilled placeholders (`[url]`, `[page name]`), a blank "valid" where what counts as valid matters, and vague outcomes such as "the correct page", "an error is shown" or "is handled".
4. Apply the full testability checklist in [ac-testability.md](../../../../docs/ai/ac-testability.md) — it's the shared basis for judging whether `test-in-browser` can check this AC and covers more cases than items 1-7 above.

## Check C - Scenario set for the page type

- **question page:** Page content, Back link, Content links (if the page has any), Next page (one per distinct outcome), Form validation (missing value, plus any other reachable error), Show saved selection. Flag a missing scenario as a comment, never a blocker.

  **Altered pages:** if the scenarios present are a clear subset of this set (for example only Back link scenarios) and every one is well formed, treat the story as one that alters an existing page. Do not flag the missing scenarios; instead note once "Altered-page story: scenario subset accepted". A missing Page content AC is then a comment, not a blocker. If the subset looks accidental (for example Page content and Back link present but no Next page on a full new-page story), flag it as a comment.
- **content page:** Page content, Back link, Content links (if any), Next page. Flag validation or saved selection scenarios.
- **check your answers page:** Page content, Back link, one Change link per summary row, Content links (if any), Next page, Form validation (if the page has a confirmation checkbox or similar field). Flag saved selection, and any AC that describes what the destination of a change link then shows.
- **dropout page:** Page content, Back link, Content links only. Flag next page, validation or saved selection scenarios.
- **confirmation page:** Page content, Entry point (from X) per previous page, Browser back, Content links only. Flag a back link, next page, validation or saved selection scenario. Flag a missing Browser back, but not as a blocker: its destination can't be inferred from a prototype.

Flag a scenario set that doesn't fit the `*Page type*:` line.

## Check D - Prototype links and Page URLs

1. The Page content AC links a prototype. Flag a missing link as a **Blocker** (unless the story is an altered-page story, where it is a comment). A prototype link whose path doesn't begin with `/handoffs` is a comment only: the writer warns about this and continues, so don't block on it.
2. Each Form validation AC links a prototype error state (`?preview=1&error=1`, or `error=<value>` for a specific validation). Flag an error AC that quotes error text or links without the query string.
3. Every page named in an AC (back link, next page, entry point, content link, browser back) is a row in Page URLs. Check the other direction too: list every row other than the first whose page title no AC names, as "Remove: <row> - not named in any AC" (a comment, not a blocker).
4. Each URL is a plausible application path starting with `/`, and each page title appears only once.

## Check E - NFRs

Using [non-functional requirements](../../../../docs/ai/non-functional-requirements.md), check every category mapped to the ticket's page type is a linked bullet. Flag a missing category unless a note explains the exclusion. Flag Security on a content, dropout or confirmation page, and Browser & device compatibility or Page load performance anywhere.

## Check F - Distinctness

Apply the distinctness rules in [ac-testability.md](../../../../docs/ai/ac-testability.md): look for two ACs that would pass or fail together, so that a failure wouldn't show which one broke (wording problems within a single AC belong to Check B). When flagging an overlap, quote both prefixes and say whether to merge them or add a distinguishing condition.
