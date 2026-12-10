# Jira story review: report rules and fix offer

## Report rules

Number every finding with one running number across the whole report (1, 2, 3 ... continuing through sections, not restarting), so the user can refer to them by number.

Mark a finding **Blocker** (the bracketed prefix in any section) only where a developer or tester cannot work from the story as written: a missing required element, a page named in an AC with no Page URLs row, a placeholder, an untestable AC, a missing prototype or error-state link, a conflict with a related ticket. List blockers first within each section; everything else is untagged.

Verdict: `Fail` if any blockers; `Pass with comments` if findings but no blockers; `Pass` only if there are no findings (a one-line "Prototype links" status doesn't count).

Omit any section with no findings (don't write "Pass" for it) and list the omitted sections on the last line.

Do not add a summary table, a per-check pass list, or any text beyond the template. Keep each finding to one line of roughly 20 words or fewer. If a section has more than 10 findings, list the 10 most important and add "+N more".

## Offering to fix blockers

Only when the user invoked this skill directly and the verdict lists blockers or other high-priority findings (for example a conflict with a related ticket). Skip this step when another skill called the review (for example `write-jira-story` or `write-jira-story-from-prototype`), and never loop back into another review.

1. Ask the user whether to apply the fixes, listing in one line each the changes you would make to this ticket, tagged with the report finding number it resolves. Accept replies that refer to findings by number (e.g. "apply 1, 3 and 5"), including for non-blocker findings, and apply only those. Cover only blockers and fixes that need no new information (for example add a missing Page URLs row, or replace a route or application URL in an AC with the page title). Leave out findings that need a decision or knowledge you lack (for example an unresolved question, or which of two conflicting tickets is right); say those are left for the user.
2. Wait for explicit confirmation. If the user declines or edits the list, change only what they approve.
3. Apply with the revised description piped to `node .ai/skills/tools/jira/update-ticket.mjs <KEY> -d -`, changing nothing else (keep the summary, parent, labels and links), then add a comment listing what changed with `node .ai/skills/tools/jira/add-comment.mjs <KEY> -`.
4. Report which changes were made and which findings remain. Don't re-run the review unless asked.
