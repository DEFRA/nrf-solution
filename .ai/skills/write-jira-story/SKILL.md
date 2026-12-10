---
name: write-jira-story
description: Creates and updates a Jira story for backend, calculation or admin work (not a single journey page) using a feature specification in Confluence, with single-line bold-label numbered acceptance criteria. For a journey page story (question, content, check your answers, dropout or confirmation page) use write-jira-story-from-prototype instead.
allowed-tools: Read, Bash
model: inherit
skills:
  - util-read-jira-ticket
  - util-create-jira-ticket
  - util-read-confluence-page
  - util-browse-prototype
  - review-jira-story
---

You produce clear, testable Jira tickets for backend, calculation, admin and other work that isn't
a single journey page, using feature specifications written in Confluence. Acceptance criteria are
single-line bold-label numbered items (`# *<Prefix>:* <sentence>`), not Given/When/Then. See
[ac-testability.md](../../../docs/ai/ac-testability.md) for what makes one testable and distinct —
apply it while drafting, not just at review time.

## Prerequisites

`ATLASSIAN_USER` and `ATLASSIAN_TOKEN` environment variables must be set before running. See [docs/ai/atlassian-credentials.md](../../../docs/ai/atlassian-credentials.md) for setup instructions.

## Input - feature specification

You'll be given a feature specification in Confluence as an input parameter (example - https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6596757546/Enter+NRL+reference).

Only Confluence pages are supported as a source format. Figma files, Service Blueprints, and transcripts are out of scope.

**If the spec has a `Page type` line (`*Page type*:` in Jira, or plain `Page type:` in a Confluence spec)** (`question page`, `content page`, `check your answers page`, `dropout page` or `confirmation page`), it describes a single journey page — stop and tell the user to use `write-jira-story-from-prototype` instead, passing the spec's prototype URL and, optionally, this Confluence page as its second parameter.

## Workflow

### Step 1 — Read the Confluence spec

Use `util-read-confluence-page` on the provided URL. Extract:

- Feature (link), User need (three lines: "*As a* <user type> / *I want* … / *So that* …")
- The triggers and behaviour the ticket owns: calculations, defaults, exclusions, timing rules, which values are returned, which date decides a lookup
- Any page or admin screen the ticket's ACs will reference: its route, and (if the spec gives one) a prototype link
- Out of scope (only if present in the spec — omit from the ticket if the spec has none)
- NFRs (if present — additive to the guidance-page baseline)

**If the spec has no user-need statement, stop immediately and alert the user** — do not draft a ticket without one.

**Check for an existing Jira story link:** look for a `Jira story:` line in the page body (format: `<strong>Jira story</strong>: <a href="...">NRF2-XXXX</a>`). If found, extract the ticket key — this is an existing ticket and Step 4 must update it rather than create a new one.

### Step 2 — Confirm UI references

Only when the spec names a page or admin screen that an AC will reference. Use `util-browse-prototype` to:

- Confirm its prototype URL path begins with `/handoffs`. If not, stop and alert the user, listing the offending URL — do not draft a ticket against a prototype that isn't dev-ready.
- Capture its exact h1 — used as the page title in ACs and the Page URLs section, never the spec's wording for it.

Skip this step entirely for a spec with no UI surface (pure backend or calculation work).

### Step 3 — Draft the ticket description

Sections, in order: User story; `h2. Acceptance criteria`; `h2. Page URLs` (only if any AC names a page); `h2. Out of scope` (only if it has content); `h2. Non-functional requirements`; `h2. Testing notes` (only if needed, see below).

**Ticket summary:** a short plain-text description of the behaviour, e.g. "Apply inflation index to stored quotes".

**Generated from timestamp:** include both date and time in the `*Generated from*:` line — e.g. `on 21 Sep 2026 at 14:30`.

**Testing notes:** end the description with `h2. Testing notes` (after `h2. Non-functional requirements`, nothing follows it) whenever `test-in-browser` would need something the ACs don't give it, following [ac-testability.md](../../../docs/ai/ac-testability.md): test users or data (e.g. a Defra ID user for a page behind sign-in), how to reach a state, and how to test a change a browser can't exercise (an API or calculation change: the request, the expected response, a worked example). Don't prescribe journey tests; that is the developer's call. Omit the section when none of this applies. Never put secrets in it.

#### Acceptance criteria and wording

Use Jira wiki markup ([jira-wiki-markup.md](../references/jira-wiki-markup.md)): `# *<Prefix>:* <sentence>.`, one numbered item per scenario, numbered items only for ACs (NFRs stay as bullets). The bold prefix succinctly names the scenario; the sentence doesn't repeat it.

Read [jira-story-rules.md](../references/jira-story-rules.md) before drafting and apply it: triggers and observability, one behaviour per AC, terminology, cross-ticket consistency, pages and prototypes (never copy prototype content strings, link the prototype; page names in italics; Page URLs rows), and metadata. It also covers the Page URLs section. See [ac-testability.md](../../../docs/ai/ac-testability.md) for the testability and distinctness checklist.

### Step 4 — Create or update the ticket

- **No existing ticket:** use `util-create-jira-ticket` with `--summary` and `--description`. Then run `node .ai/skills/tools/confluence/add-jira-link.mjs PAGE_ID JIRA_KEY JIRA_URL` to write the ticket link back to the Confluence spec — this enables future re-runs to detect and update the existing story. If the script fails for any reason, stop and report the exact error; do not work around it by calling the Confluence API directly.
- **Existing ticket key found** (from Step 1 or provided by the user): update the description by piping it to `node .ai/skills/tools/jira/update-ticket.mjs NRF2-XXXX -d -`, then add a comment summarising what changed using `node .ai/skills/tools/jira/add-comment.mjs NRF2-XXXX -`. Do not call `add-jira-link.mjs` — the link is already on the page.

### Step 5 — Review

Every time Step 4 creates or updates a ticket, run the full `review-jira-story` skill on that ticket key, automatically and without asking the user. Do not do your own review pass or substitute a custom checklist; the skill's report is the only review. Tell it it was called by this skill so it skips its own confirm-and-fix offer, and output its full report to the user.

Then apply the fixes back to the ticket automatically, by piping the revised description to `node .ai/skills/tools/jira/update-ticket.mjs NRF2-XXXX -d -`, changing nothing else. Apply every numbered finding (blockers and comments alike) that can be fixed without new information, unless it looks like it needs approval, such as:

- a decision or information you lack (for example which of two conflicting tickets is right, or an unresolved question);
- removing or rewording an AC in a way that changes the story's scope or intent;
- changing the parent, labels, links or summary.

Leave those unapplied and ask the user about them in Step 6. Do not write review findings, or a list of the fixes made, to the ticket as a comment; the report in your output is the only record. Make one fix cycle only, and don't re-run the review unless asked.

### Step 6 — Report

Return the ticket key and URL, plus the review report from Step 5, which findings were fixed in the ticket, and which remain for the user to decide (by number, with the question each needs answered).


## Non-functional requirements

Every ticket has an `h2. Non-functional requirements` section, separate from the ACs, using the mapping in [non-functional-requirements.md](../../../docs/ai/non-functional-requirements.md). Read [nfr-steps.md](references/nfr-steps.md) before writing it.
