---
name: review-jira-story
description: Reviews a feature Jira story for dev-readiness (prototype links, testable ACs, duplication, page URLs, redundancy, inconsistencies with linked tickets) and returns a short structured report. TRIGGER automatically after creating a new Jira story or significantly updating one (new or changed ACs, scope, context or links), whether or not write-jira-story was used, and whenever asked to review or sanity-check a story. For a single journey page story use review-jira-story-from-prototype instead.
---

## Parameters

`args` is a Jira ticket reference (e.g. `NRF2-1260`) or full URL (e.g. `https://eaflood.atlassian.net/browse/NRF2-1260`). If given a URL, take the ticket key from it.

This skill is read-only until the report is delivered: never edit the ticket, add comments or change links on your own. The only exception is the confirmed fix offer in [Step 5](#step-5--offer-to-fix-blockers).

Prerequisite: `ATLASSIAN_USER` and `ATLASSIAN_TOKEN` must be set. See [atlassian-credentials.md](../../../docs/ai/atlassian-credentials.md).

## Principles

- **Review the main ticket only.** Related tickets are scanned solely to spot major inconsistencies with the main ticket. Never review, grade or list issues in a related ticket's own content.
- **Be super-concise.** The reader must be able to scan the report in seconds and understand every problem. Report only problems; never list items that pass (except the one-line Prototype links status). One short line per finding, with no filler, preamble, background or restating the ticket. Quote only the few words needed to locate it. Leave out anything that doesn't help the reader fix the ticket.
- **Be constructive.** Where a fix is obvious, give it in a few words.

## Steps

### Step 1 — Fetch the ticket

Use `util-read-jira-ticket` with the ticket key. Work from the raw description text.

**If the ticket has no description, stop and alert the user.**

**If the story has a `*Page type*:` line (it's a single journey page written from the prototype), don't run these checks: run the `review-jira-story-from-prototype` skill on the same ticket instead, return its report as yours, and stop.**

Note the status, parent key, subtasks and the `Linked Issues` section.

### Step 2 — Scan related tickets

Fetch with `util-read-jira-ticket`, in this order, stopping at 8 tickets in total:

1. Linked issues and subtasks.
2. Ticket keys mentioned in the description.
3. Sibling stories under the same parent (`node .ai/skills/tools/jira/get-epic-issues.mjs <PARENT_KEY>`; if it fails, carry on without). Only those whose summary overlaps this ticket's pages or behaviour; skip Done/Closed unless closely overlapping.

For each, read only enough to answer the Step 3 consistency question. Don't check its prototype links, testability or structure.

### Step 3 — Run the checks

Read [checks.md](references/checks.md) and run every check (1 prototype links, 2 testability, 3 duplication, 4 page URLs, 5 redundancy, 6 consistency with related tickets, 7 other readiness). Collect all findings before reporting.

## Step 4 — Report

Read [report-format.md](references/report-format.md) and [jira-review-common.md](../references/jira-review-common.md) and report in exactly that structure.

## Step 5 — Offer to fix blockers

Follow "Offering to fix blockers" in [jira-review-common.md](../references/jira-review-common.md).
