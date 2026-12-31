# Checks 1–7

Run every check. Collect all findings before reporting.

## 1. Prototype links

Collect every prototype link in the description. Don't fetch or curl them — judge by URL only.

- If every path begins with `/handoffs`, report one line: "All prototype links are dev-ready." Don't list them.
- Otherwise list only the links that don't begin with `/handoffs` (not dev-ready) — Blocker.
- Also flag placeholders or non-full URLs, and error-state outcomes on any page with a form field not linking to the error preview: `?preview=1&error=1` (empty submission) or `?preview=1&error=format` (invalid format).
- Flag links whose path prefix (the folder or version segment before the page name) differs from the other links.

## 2. Testability

ACs are single-line bold-label numbered items (`# *<Prefix>:* <sentence>`), not Given/When/Then. Apply the full checklist in [ac-testability.md](../../../../docs/ai/ac-testability.md) (testability and distinctness) to every AC, for every story whether or not it builds a page, and the triggers, observability and wording rules in [jira-story-rules.md](../../references/jira-story-rules.md). Also flag:

- An empty or untitled AC, or one still numbered with a placeholder prefix.
- A bold prefix that repeats the sentence, or a sentence that repeats the prefix instead of adding the concrete detail.

## 3. Duplication

- **Context ↔ ACs:** flag Context bullets or Notes that restate something an AC already asserts, or ACs that merely repeat Context. Recommend cutting the Context to what the ACs don't already say.
- **Within the description:** the same page, link or rule stated twice (for example a prototype link repeated as a URL, or a rule repeated across ACs).

## 4. Page URLs

Compare the page URLs section with the pages the ACs and Context actually require, in both directions. If there is no such section, report only pages the ACs name without stating a path. List only:

- URLs to **remove**: not needed to implement or test this ticket (page not named in any AC, or listed for context only).
- URLs **missing**: a page an AC names with no URL in the page URLs subsection (Blocker).
- Labels that aren't the page's own name, bullets with no route, duplicated routes.
- **Application page URLs in ACs:** paths/URLs of pages in this application must not appear in ACs. They belong only in the page URLs subsection, with the page title mapped to each URL; ACs then refer to pages by title. Flag any AC containing an application page URL or path and suggest replacing it with the page title (adding the page to the subsection if missing). Also flag any page title in an AC that isn't in italics or doesn't match a page title row in the subsection exactly; suggest the best-guess row title in italics. External links (for example to GOV.UK) and prototype links are fine in ACs and need no entry in the subsection.

## 5. Redundancy

Flag sections or headings that add no information, and recommend removing them:

- Sections containing only `TBC`, `TBD`, `?`, `N/A`, `None` or similar (for example an empty NFRs or Notes section).
- Empty headings, empty AC stubs, stray template text.
- Terminology or glossary lists with undefined or truncated entries.
- NFR categories that don't apply (Browser & device compatibility and Page load performance should not be listed).

## 6. Consistency with related tickets

Using the Step 2 scan, list only **major** inconsistencies between this ticket and the others:

- **Conflict:** same condition, different or opposite outcome — Blocker.
- **Duplicate:** same condition and outcome in both — say which ticket should own it.
- **Ownership overlap or gap:** both claim to build the same thing, or each lists it as the other's.
- **Referenced ticket** mentioned in the description but not linked in Jira, or that doesn't cover what this story says it does.
- **Blocking status:** this ticket depends on a ticket that is Won't do / closed, or this ticket's own status is Won't do / Done while still being reviewed.

Name the ticket key and the colliding point in one line. Do not report other problems with the related tickets.

## 7. Other readiness

Report only if there's a problem, and keep to one line each:

- No user-need statement, no parent, or no numbered bold-label ACs.
- A `Generated from` Confluence page modified after the ticket's stamped date (possible drift). Fetch it with `util-read-confluence-page`. If the date can't be read, say so.
- Behaviour in Notes/Context/Out of scope that the story owns but no AC covers, or an AC asserting something stated nowhere else.
- Out-of-scope items that depend on another ticket but name no ticket or owner.
- Unresolved questions the ACs depend on (Blocker if the AC can't be tested without the answer).
- Judgement calls, phrased as a question, not a certainty — only when the story clearly touches them:
  - Accessibility / Security missing from NFRs for a story that adds a page or form (see [non-functional requirements](../../../../docs/ai/non-functional-requirements.md)).
  - Stored/sent data with no backend or data-catalogue AC (see `data-catalogue`).
  - New page, step or dropout with no analytics AC (see `analytics`).
  - User-owned data or token/sign-in flows with no audit, authorisation or expiry AC.
  - Stored values the story reads or writes with no rule on whether they can change after commit, or records whose relationship (which refers to which) isn't stated.
  - New or changed journey with no note about updating journey tests.
