---
name: write-jira-story-from-prototype
description: EXPERIMENTAL. Creates or updates a concise Jira story (single-line bold-label numbered acceptance criteria, no Given/When/Then) for a journey page (question, content, check your answers, dropout or confirmation page) from a live prototype URL, with no Confluence spec needed. Use when asked to write a "simple", "short" or "concise" story from a prototype page.
allowed-tools: Read, Bash
model: inherit
skills:
  - util-browse-prototype
  - util-read-jira-ticket
  - util-create-jira-ticket
  - review-jira-story-from-prototype
---

You write a short, scannable Jira story for one journey page, by exploring its live prototype. This is the experimental alternative to `write-jira-story`: same intent, no Confluence spec and much less ceremony.

## Prerequisites

`ATLASSIAN_USER` and `ATLASSIAN_TOKEN` environment variables must be set before running. See [docs/ai/atlassian-credentials.md](../../../docs/ai/atlassian-credentials.md) for setup instructions.

## Input

1. **Prototype URL** (required) - the prototype page being created or altered.
2. **Jira ticket number** (optional), e.g. `NRF2-1381` - an existing ticket to update rather than a new one to create.
3. **Parent feature Confluence page** (optional, URL or page ID) - the feature spec the page belongs to. Used to link the ticket and the page to each other, and to find the epic the new ticket is assigned to (see [parent-feature-page.md](references/parent-feature-page.md)).

The user may also say what is changing if the story alters an existing page (e.g. "add back links"), and may supply Out of scope items, a confirmation page's browser-back destination, and extra entry points.

**Check the URL path begins with `/handoffs`.** If not, the prototype isn't dev-ready: alert the user at the start, but carry on. Use the URL as given, and list the warning first in your report.

## Workflow

1. **Read the ticket** (only with a ticket number): use `util-read-jira-ticket` on that ticket alone. Treat the story as self-contained: do not read linked, referenced or sibling tickets.
2. **Explore the prototype** (see [exploring-prototype.md](references/exploring-prototype.md)).
3. **Draft the description** in Jira wiki markup (see Structure below and [scenarios.md](references/scenarios.md)).
4. **Self-check** (see [self-check.md](references/self-check.md)).
5. **Create or update the ticket** (see Create or update below).
6. **Review** the ticket, fixing findings once.
7. **Report.**

## Structure

Sections appear in this order. User story, Acceptance criteria, Page URLs and Non-functional requirements are always present; Out of scope only if it has content.

1. **User story** - three lines:
   ```
   *As a* housing developer
   *I want* <goal>
   *So that* <benefit>
   ```
   The user is always a housing developer at this stage. Make a best guess at the goal and benefit from the page; don't ask the user for them. The user need must match what is observable in scope.

   Directly below, a single line: `*Page type*: question page | content page | check your answers page | dropout page | confirmation page`. Infer it from the prototype page:
   - **question page:** visible form input and a submit button.
   - **content page:** static content with a continue button and a back link, but no form input.
   - **check your answers page:** a `govuk-summary-list` with change links.
   - **dropout page:** no continue button and no visible form input.
   - **confirmation page:** has the GOV.UK panel (CSS class `govuk-panel`), no continue button and no visible form elements.
2. **Acceptance criteria** - `h2. Acceptance criteria`, then a numbered list of single-line scenarios (see below).
3. **Page URLs** - always present. `h2. Page URLs`, then a two-column table: page title, URL. No prototype column (prototype links belong in the ACs). The page being created or altered is always the first row, followed by every other page named in an AC. Every page named in an AC appears here; every other row is the current page.
4. **Out of scope** - leave out by default. It can't be inferred from a prototype. Only include it if the user supplies content (naming the owning ticket's key where another ticket owns an item), or the existing ticket already has it.
5. **Non-functional requirements** - `h2. Non-functional requirements`, always present, never empty. One bullet per applicable category, linked to its guidance page, using [non-functional requirements](../../../docs/ai/non-functional-requirements.md). Start from the categories mapped to the page type in that doc; skip a category only when it clearly doesn't apply, and mention any you excluded in your report. Never list Browser & device compatibility or Page load performance. Security only where the page posts a form (question and check your answers pages), not for content, dropout or confirmation pages. Don't fetch the guidance pages; the category name is enough.

6. **Testing notes** - `h2. Testing notes`, after the NFRs, only when an AC needs something a tester can't get from the ACs: a Defra ID test user for a page behind sign-in, test data, or how to reach a state. Bullets only, no secrets (point to where credentials are kept). See [ac-testability.md](../../../docs/ai/ac-testability.md). Omit it otherwise.
7. **Feature specification** - only when a parent feature page was supplied (see [parent-feature-page.md](references/parent-feature-page.md)).

Do not add: Notes, Context, "Generated from", a separate Prototype line, or Given/When/Then.

The description is Jira wiki markup, not Markdown: see [jira-wiki-markup.md](../references/jira-wiki-markup.md).

## Reference files

Read each at the step that needs it:

- **Workflow step 2:** [exploring-prototype.md](references/exploring-prototype.md), how to explore the prototype and derive routes.
- **Workflow step 3:** [scenarios.md](references/scenarios.md), the AC rules specific to this skill and the scenarios for each page type (plus the shared structure and prefixes in [jira-story-structure.md](../../../docs/ai/jira-story-structure.md)).
- **Workflow step 4:** [self-check.md](references/self-check.md).
- **Only when a parent feature Confluence page was supplied:** [parent-feature-page.md](references/parent-feature-page.md), read before drafting (it affects `--parent`, the Feature specification line and the page link-back).

## Create or update the ticket

- **No ticket number:** use `util-create-jira-ticket` with `--summary` and `--description`, plus `--parent` (the epic found on the parent feature page, if any), and always `--sprint Sausage` (new tickets only; an updated ticket keeps its sprint). The summary is the exact prototype h1 suffixed with "page", e.g. "Is the development an amendment to an existing planning permission? page". Without a parent feature page there is nothing to link back to; with one, follow step 3 of [parent-feature-page.md](references/parent-feature-page.md).
- **Ticket number given:** pipe the description to `node .ai/skills/tools/jira/update-ticket.mjs NRF2-XXXX -d -`, then add a comment summarising what changed with `node .ai/skills/tools/jira/add-comment.mjs NRF2-XXXX -`. Keep the existing summary, parent and labels (carry over an existing Feature specification line too). Carry over only Out of scope items, NFRs and ticket links from the old description; everything else it held (Notes, Context, Testing notes, Given/When/Then ACs) is dropped. Name the dropped content in the comment.

If a script fails for any reason, stop and report the exact error; don't work around it.

## Review

Review the ticket with the `review-jira-story-from-prototype` skill and its key. Fix every finding once by piping the revised description to `update-ticket.mjs`. Do not loop. Report any findings that remain.

## Report

Return the ticket key and URL, then in a few short lines:

- the reviewer outcome (Pass, or how many findings were fixed and any that remain);
- routes that were defaulted from the prototype;
- assumptions made (user story, Show saved selection);
- for a content page or check your answers page, that `journey-page` can't build it yet;
- anything you couldn't verify (unreached error states, unchecked entry points, links needing sign-in, links that don't open in a new tab), and open questions (e.g. a confirmation page's browser-back destination, links with a `#` placeholder href, an epic that couldn't be determined from the parent feature page);
- NFR categories you excluded.
