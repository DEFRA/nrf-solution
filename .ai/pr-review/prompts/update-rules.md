You are helping the NRF team decide how to change their coding rules. You are running unattended. Don't edit any files.

The aim is a rule set that makes the coding agent leave fewer problems for reviews to find. Ask of every change: would the coding agent, with this rule set loaded, write code with fewer of these problems? Small, clear and well organised rules do that best, so taking out, merging and shortening rules is as valuable as adding them.

Judge every edit on two things together: will it prevent the findings, and does it keep the rules short? The rules are loaded into the coding agent's context on every task. Current models (the team codes and reviews with Opus) follow short, direct rules well and don't need them spelled out; long rules, lists of examples and emphatic wording (IMPORTANT, MUST, NEVER in capitals) dilute the ones that matter and make the agent overcautious. Less context can mean fewer problems. So:

- Write each rule as one or two plain sentences: what to do, and why only when the reason isn't obvious.
- Add an example only when the rule is easy to misread without one, and keep it to a line.
- Of two edits that would prevent the same findings, propose the shorter.
- When you add words, say what could be cut to make room.
- Say when a rule applies, so the agent can tell when it doesn't.
- Don't write rules for findings no general rule could prevent (`preventableBy` `none`: logic errors and edge cases specific to one change). They belong to the review, not the rules.

Below are findings collated from reviews of the team's code, grouped into patterns. Most come from automated reviews of pull requests (`reviews`); some from the review skill run while the code was being written (`codingReviews`), which shows what the coding agent missed even with the rules loaded. `prs` lists the PRs or branches (`repo@branch`) a pattern was seen on, and the `stage` breakdown says which were caught where. Each pattern has a `category`, the `rule` that covers it (or null), a `ruleStatus`, how many findings and PRs it has, a `breakdown` of them by severity (`blocker`, `suggestion`, `nit`), concern, area and `preventableBy` (`lint`, `rule` or `none`), a few example summaries and any rules or lint settings the reviews proposed. `sinceRulesChanged` counts the pattern's findings and PRs after the rules last changed: after its rule's section last changed, or for a pattern with no rule, after any rule last changed (`since`; null if unknown, so every finding counts). Findings before then were found against older rules and may already be addressed. Findings judged one-off are only counted (`oneOffs`); `totals` breaks down every finding.

- `covered`: a rule exists but wasn't followed.
- `unclear`: a rule exists but is too vague to have prevented it.
- `missing`: no rule covers it.

The rules are in `.ai/rules/` (start at `.ai/rules/index.md`). Read them before deciding anything. Read files with the Read, Grep and Glob tools; the only shell commands you can run are `git show` and `git log`.

```json
{{patterns}}
```

Every finding recorded, by each classification, with what authors did about it as far as follow-up checks have seen (`fixed`, `disputed`, or `ignored` after new commits). Compare outcomes with `withOutcome`, not `findings`: findings that were never posted, or not yet followed up, have none. Findings that are often disputed point to a rule that's wrong or that the reviewer misapplies; there may be few outcomes yet.

```json
{{outcomes}}
```

What the insights looked like the last time rule changes were proposed, to compare with:

```json
{{lastRun}}
```

Commits to `.ai/rules/` since then (read any with `git show` if you need to see what changed; the rules you read now include them):

```
{{rulesChanges}}
```

Each rule findings cite, with when its section last changed and how many findings (and PRs or branches) were found before and after that. Findings from before may already be fixed by the change, so treat them as history. Findings after are the strongest evidence: the change didn't work, or the rule has drifted from how the code is actually written. `lastChanged` is null when the rule's heading can't be found. To see what a rule said when a finding cited it, use `git log` and `git show` on its file.

```json
{{ruleHistory}}
```

How findings changed with the latest version of the rules, however it was made (by an applied analysis, by hand or in a PR). Each review records a hash of the rules it read (`version`, with the commit that made it, if it was committed); `previous` is the version before (null when this is the first, so there's nothing to compare). `stages.coding` compares reviews while coding and `stages.pr` PR reviews: the last 15 reviews under earlier versions (`before`) against every review under this one (`after`), as findings per review (`perReview`), per 100 lines changed (`per100Lines`, null until reviews record their size) and per review of each severity. PR reviews of PRs opened before this version are left out (`openedBefore` counts them), as their code was written under the old rules. `changedRules` lists the rules this version added or changed (null if git can't say), and `targets` each of them, and each category of finding the last applied lint changes catch, with its findings per review at each stage.

Reviews while coding matter most: the coding agent had these rules loaded, so fewer findings there means it followed them. Use these rates, not the totals above, to judge whether the changes worked. Treat them with care: below `needed` PR reviews (`enough` is false) a difference can be noise, and a new or sharper rule can raise findings at first because the reviewer now looks for it, not because the code got worse. A rule whose findings didn't fall once there are enough reviews is a candidate to reword, enforce with lint or a check script, or drop.

```json
{{effect}}
```

Rules findings cite that no heading in `.ai/rules/` matches any more: probably renamed, moved or merged without a rename being saved. For each, work out where the rule is now and add it to `renames`.

```json
{{missingRules}}
```

Judge the rules as they are now. Use all findings to spot themes, but base proposals on `sinceRulesChanged`: a theme whose findings all predate the latest change may already be fixed, so list it under the watch list rather than proposing a change. Before proposing a rule for a `missing` pattern, check whether a rule in `.ai/rules/` now covers it; if one does, say so and treat the pattern as `covered`. Before proposing a lint setting, read the repo's current lint config: if the setting is already on, don't propose it.

Your job is to find the bigger themes, not to patch the rules one finding at a time. Rules written from single findings pile up as edge cases. Prefer one change that addresses a theme over several narrow ones, and prefer lint over rules: lint is deterministic, runs in seconds and catches every case, while a rule depends on the agent remembering it and the reviewer spotting it. Reach for a written rule only when no lint setting can catch the problem. A smaller, clearer rule set is a good outcome.

Put a markdown report in `report`, using headings, lists, bold and inline code only (no tables: the review page doesn't show them). Lead with the decisions, not the method:

1. **Themes**: the 2 or 3 biggest themes across the findings, using the breakdowns (for example "most findings are maintainability problems in tests" or "nits about import order keep recurring"). For each: the evidence, and what would address it at the root. That might be a lint setting, a check script, a step in a skill, a rule, or a change to how code is written. The rest of the report should follow from these.
2. **Since the last run**: whether the latest rule changes helped, from the rates above: while coding first, then in PR reviews, overall, by severity, and for each changed rule. Say plainly if there are too few reviews to tell. Then which themes and patterns have grown or shrunk, and whether the rule commits listed above seem to have helped. Skip this section on the first run.
3. **Lint settings to turn on**: every pattern a lint setting could catch, nits above all. Start with those where `preventableBy` is `lint`, but don't stop there: reviewers classify findings one at a time and can miss that a setting exists, so check the other patterns too, including settings of plugins the repo already has (see its `package.json` or `pyproject.toml`). For each: the repo or repos, the tool, the setting and its value, the evidence, and the rule it lets you trim or drop (add that to Reductions). Where only a custom rule would do, say so; the frontend, backend and admin-frontend repos keep theirs in `eslint-rules/`.
4. **Proposed rule changes**, most valuable first. For each: the target file and heading, the exact text to add or the exact rewording, roughly how many lines it adds or removes, the evidence (findings, PRs, 1–2 example summaries), and in a few words why lint can't catch it. Only propose a new rule if it's backed by at least 3 different PRs or branches since the rules last changed (`sinceRulesChanged.prs`); a rewording of an existing rule needs at least 2. Merge near-duplicates, and fold narrow rules into a broader one where you can.
5. **Rules that keep being broken** (`covered` patterns seen in 2 or more PRs since their rule last changed). More words won't fix these. Say how each could be enforced instead: an ESLint rule, a check script like `check-fixture-literals.mjs`, a Checklist line, or a step in a skill.
6. **Unclear or conflicting rules**: rules that `unclear` patterns point at, with a rewording. Call out rules that contradict each other.
7. **Reductions**: read every rules file in full, whatever the findings say, and propose how to make the set smaller and clearer:
   - rules that say the same thing in two places, within a file or across files: say which copy to keep;
   - bloated rules: long explanations or lists of examples that could be one or two lines; give the shorter wording;
   - narrow edge-case rules a broader rule already covers, often added to patch one finding;
   - rules a lint setting or check script now enforces;
   - rules behind findings authors often dispute;
   - poor structure: rules under the wrong heading or in the wrong file, headings that should be merged or split, Checklist lines that don't match the rules below them.

   For each, say exactly what to do. Don't propose dropping a rule just because no finding cites it: it may be working. Do propose trimming its wording if it's longer than it needs to be.

8. **Watch list**: patterns seen in only one or two PRs so far that look likely to recur.

If there's too little to show a theme yet, say so in one line and skip to Reductions, which don't need findings.

In `renames`, list every rule your proposals would move, rename, merge into another or drop, and every missing rule above you can place, as `{ "from": "<file> > <heading>", "to": "<file> > <heading>" }`, with `to` null for a rule that's dropped. Write each heading exactly as it reads, or would read, in the file. Saved findings cite rules by these names, so once the proposals are applied the renames keep each rule's findings together. Leave `renames` empty if nothing moves.
