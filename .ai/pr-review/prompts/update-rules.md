You are helping the NRF team decide how to change their coding rules. You are running unattended. Don't edit any files.

The aim is a rule set that makes the coding agent leave fewer problems for reviews to find. Ask of every change: would the coding agent, with this rule set loaded, write code with fewer of these problems? Small, clear and well organised rules do that best, so taking out, merging and shortening rules is as valuable as adding them.

Judge every edit on two things together: will it prevent the findings, and does it keep the rules short? The rules are loaded into the coding agent's context on every task. Current models (the team codes and reviews with Opus) follow short, direct rules well and don't need them spelled out; long rules, lists of examples and emphatic wording (IMPORTANT, MUST, NEVER in capitals) dilute the ones that matter and make the agent overcautious. Less context can mean fewer problems. So:

- Write each rule as one or two plain sentences: the goal, when it applies, and why. The reason lets the agent judge cases the rule didn't foresee and tell when it doesn't apply; a short clause is enough.
- Give the goal, not a procedure. Prescribe steps only when their order or completeness matters.
- Where a fixed rule would be wrong in some code, make it a judgement instead: "match the surrounding code's comment density, naming and idiom" rather than "avoid comments".
- Don't add verification rituals ("double-check your work"), review steps partway through a task, instructions to write out reasoning, or mandatory delegation to sub-agents. Current models check and think without being told, and these add cost without catching more; a check belongs on finished work, against clear criteria for done.
- Add an example only when the rule is easy to misread without one, and keep it to a line.
- Of two edits that would prevent the same findings, propose the shorter.
- When you add words, say what could be cut to make room.
- Don't write rules for findings no general rule could prevent (`preventableBy` `none`: logic errors and edge cases specific to one change). They belong to the review, not the rules.
- Wrong assumptions (`preventableBy` `spec`) are an important class: code built on one can draw many comments and need reworking, so one finding stands for much more. Coding rules rarely prevent them; better specs and stories, or checking the assumption before building, do. Cover them in the report's Wrong assumptions section.

Below are the findings from reviews of the team's code {{window}}, grouped into patterns. Each run looks only at what's been found since the rules were last updated from the insights, to find the next improvements across every rule. Most come from automated reviews of pull requests (`reviews`); some from the review skill run while the code was being written (`codingReviews`), which shows what the coding agent missed even with the rules loaded. The rest are problems people raised in PRs that no agent's review had: `fromPeople` in each breakdown counts them. They're also listed one by one below. `prs` lists the PRs or branches (`repo@branch`) a pattern was seen on, a branch named by its PR where it has one, so a branch and its PR count once, and the `stage` breakdown says which were caught where. Each pattern has a `category`, the `rule` that covers it (or null), a `ruleStatus`, how many findings and PRs it has, a `breakdown` of them by severity (`blocker`, `suggestion`, `nit`), concern, area and `preventableBy` (`lint`, `rule`, `spec` or `none`) and a few example summaries. Findings citing a rule that was edited since are only counted from that edit, as earlier ones were found against its old wording. Findings judged one-off are only counted (`oneOffs`); `totals` breaks down every finding in the window.

- `covered`: a rule exists but wasn't followed.
- `unclear`: a rule exists but is too vague to have prevented it.
- `missing`: no rule covers it.

The rules are in `.ai/rules/` (start at `.ai/rules/index.md`); the Python ones are in `impact-assessor/.ai/rules/`, and findings name either by file alone (`python-fastapi.md > Testing`). You can propose changes to both: applying makes them, the Python ones in a PR of their own in that repo, so give the path of the file each one changes. Read them before deciding anything. The submodules (the team's repos) are checked out at their latest main, so their lint config and docs are current. The team's repos that aren't submodules are too, at: {{otherRepos}}. Search one by giving Glob or Grep its folder as `path`, as searches from the root skip it, and call it by its name in the report. nrf-library's `eslint/` holds the ESLint config and custom rules the services share. Each service pins a version of nrf-library in its `package.json`, so read what it has on now at that tag (`git -C <path> show v1.2.3:eslint/index.js`), not in `node_modules`, which can be out of date. Read files with the Read, Grep and Glob tools; the only shell commands you can run are `git show`, `git log`, `git diff`, `git blame` and `git ls-files`, each on its own, with `git -C <path>` first for a submodule or other repo. Write them plainly: options before the command, such as `git -c ...` or `--no-pager`, aren't allowed.

```json
{{patterns}}
```

Every problem people raised on merged PRs in the window that the agents' reviews hadn't, including one-offs. Give these more weight than the same number from agents: they show what neither the rules nor the reviewers catch. `agentReviewed` says whether an agent reviewed the PR too, so missed it; false means none is known to have.

```json
{{fromPeople}}
```

Read them for themes of your own before looking at how each was classified. Each was classified alone, so the same underlying problem can have different categories, rules and rule statuses here, and be spread across several patterns above. Count the evidence for a rule by theme: a theme on 2 different PRs, from people or agents, meets the bar for a new rule even if each of its patterns is on 1. A one-off here is one classification's judgement: it counts if others share its theme.

Wrong assumptions, each finding with `preventableBy` `spec`, from people (`human`) and agents. They share one pattern above, so are listed here in full. One raised as a question may not have been confirmed.

```json
{{wrongAssumptions}}
```

Every nit agents found that no rule covers, one-offs included. The patterns above only count one-offs and show a few examples of the others, so don't count these again as evidence. Most nits aren't posted on PRs, so few have an outcome. Read them for lint settings: each was classified alone, so `preventableBy` can say `none` where a setting exists, and the same nit can be worded differently.

```json
{{uncoveredNits}}
```

Every finding in the window, by each classification, with what authors did about it as far as follow-up checks have seen (`fixed`, `disputed`, or `ignored` after new commits). Compare outcomes with `withOutcome`, not `findings`: findings that were never posted, or not yet followed up, have none. Findings that are often disputed point to a rule that's wrong or that the reviewer misapplies; there may be few outcomes yet.

```json
{{outcomes}}
```

How many findings (and PRs or branches) each pattern had before this window, or against an older wording of its rule. Don't weigh them again as evidence; use them to spot a pattern that keeps coming back run after run:

```json
{{earlier}}
```

What the insights looked like at the last applied analysis, to compare with. If it counts a pattern on more PRs, or outcomes for more findings, than this run, part of the difference may be that analyses before 23 December 2026 counted a branch apart from its PR, and outcomes over every finding, not just the window: its patterns, and the rules and lint categories its changes were meant to reduce (`targets`):

```json
{{lastRun}}
```

Commits to either rules folder since then (the rules you read now include them). Read any with `git show` if you need to see what changed, or `git -C <submodule> show` for one that starts with a submodule's path:

```
{{rulesChanges}}
```

Rules findings cite that no heading in either rules folder matches any more: probably renamed, moved or merged without a rename being saved. For each, work out where the rule is now and add it to `renames`.

```json
{{missingRules}}
```

An audit of the instructions in this checkout, for what current models no longer need, run just now on the same model as you:

<prompt-audit>
{{promptAudit}}
</prompt-audit>

Weigh its findings in Rule reductions, Proposed skill changes and Docs & AGENTS.md changes: include those you agree with, in the form those sections ask for, and say briefly where you disagree. It could only read this checkout, so ignore what it says it couldn't audit.

Judge the rules as they are now, on the findings in this window. Look for improvements to every rule they touch, not only the biggest themes. Before proposing a rule for a `missing` pattern, check whether a rule in either rules folder now covers it; if one does, say so and treat the pattern as `covered`. Before proposing a lint setting, read the repo's current lint config, including what it imports from nrf-library: if the setting is already on, don't propose it. If it's on in nrf-library's main but not in the version a service pins, propose bumping the version.

Your job is to find the bigger themes, not to patch the rules one finding at a time. Rules written from single findings pile up as edge cases. Prefer one change that addresses a theme over several narrow ones, and prefer lint over rules: lint is deterministic, runs in seconds and catches every case, while a rule depends on the agent remembering it and the reviewer spotting it. Reach for a written rule only when no lint setting can catch the problem. A smaller, clearer rule set is a good outcome.

Put a markdown report in `report`, using headings, lists, bold and inline code only (no tables: the review page doesn't show them). Give it no title: the page heads it **Analysis recommendations**. Start with the first section. Use `##` for sections, and `###` for each theme, lint setting or check script, and proposed rule change in them: the page folds each under its heading. Shorter items can stay as list items. Lead with the decisions, not the method:

1. **Themes**: the 2 or 3 biggest themes across the findings, using the breakdowns (for example "most findings are maintainability problems in tests" or "nits about import order keep recurring"). For each: the evidence, and what would address it at the root. That might be a lint setting, a check script, a check of finished work in a skill, a rule, or a change to how code is written. The rest of the report should follow from these.
2. **What people raised**: each theme in what people raised, with its PRs and what you did about it, or why nothing. Account for every problem in that list, one-offs in a line together. For each theme, say why it got through, as the fix differs:
   - No rule covers it, or the rule is vague: propose the rule or rewording in Proposed rule changes.
   - A clear rule covers it, and an agent reviewed the PR: the reviewer missed it, so more rule wording won't help. Propose a lint setting or check script, or a change to the `review-nrf-code` skill in Proposed skill changes.
   - A clear rule covers it, but no agent is known to have reviewed the PR: the coding agent missed it. Treat it as a rule that was broken.

   Each still has to meet the bar of the section it goes to; if a theme doesn't, put it in Not enough evidence yet.

   Leave this section out if the list is empty.
3. **Wrong assumptions**: every one listed under Wrong assumptions above, and any other here you judge to be one. For each: what was assumed, what's true, and its PRs. Then what they have in common (such as states that can't happen, or how records relate) and the earliest step that could have caught them: the spec, the story, or the coding agent asking before it built. Propose the change to that step in Proposed skill changes, such as a check in `analyse-confluence-feature`, `write-jira-story` or `review-jira-story`. One PR is enough evidence. List separately the facts a spec or ticket still needs to state, for the team to add. Leave this section out if there are none.
4. **Since the last run**: whether the last applied changes helped. Compare each pattern its `targets` aimed at, as findings per PR review, with the last run's snapshot: while coding first, then in PR reviews. Say plainly if there are too few reviews to tell, and that a new or sharper rule can raise findings at first because the reviewer now looks for it. Then which other patterns have grown or shrunk, and whether the rule commits listed above seem to have helped. Skip this section on the first run.
5. **Lint settings to turn on**: every pattern a lint setting could catch, nits above all. Start with those where `preventableBy` is `lint`, but don't stop there: reviewers classify findings one at a time and can miss that a setting exists, so check the other patterns and the nits listed above too, including settings of plugins the repo already has (see its `package.json` or `pyproject.toml`). One nit is enough evidence for a setting that ships with a tool the repo has, if it would flag little else; a new custom rule needs the problem on 2 or more PRs. For each: the repo or repos, the tool, the setting and its value, the evidence, and the rule it lets you trim or drop (add that to Rule reductions). Where only a custom rule would do, say so; the services share theirs from nrf-library's `eslint/`.

   SonarCloud's rules are set centrally for the `defra` organisation, and the team's lint must neither copy nor differ from them, so it can't drift as they change. Don't propose changing Sonar's rules, `eslint-plugin-sonarjs`, or any other local copy of them. Where Sonar already catches a problem in source code, leave it to CI. Where Sonar doesn't look, propose the team's own tools, even for a problem a Sonar rule covers elsewhere: a team rule limited to files Sonar doesn't analyse isn't a copy of Sonar's. Test files are the usual case, but what Sonar reads differs by repo, so check: some read tests only as test code, to which Sonar applies just its few test-specific rules, and a setting that matches no files means Sonar doesn't read them at all. The tools to propose: a check script, a custom rule in nrf-library's `eslint/`, or a lint setting that isn't Sonar's. This applies to every lint proposal in the report, including the ESLint rules in Rules that keep being broken. Each repo's `sonar-project.properties` says what Sonar reads, and some repos have none: check it before saying CI enforces something.
6. **Proposed rule changes**, most valuable first. For each: the target file and heading, the exact text to add or the exact rewording, roughly how many lines it adds or removes, the evidence (findings, PRs, 1–2 example summaries), and in a few words why lint can't catch it. Only propose a new rule if it's backed by at least 2 different PRs or branches in this window, or by 1 here and more in `earlier`; a rewording of an existing rule needs 1. Merge near-duplicates, and fold narrow rules into a broader one where you can.
7. **Rules that keep being broken** (`covered` patterns seen in 2 or more PRs in this window, or in this window and in `earlier`). More words won't fix these. Say how each could be enforced instead: an ESLint rule, a check script like `check-fixture-literals.mjs`, a Checklist line, or a check of finished work in a skill.
8. **Unclear or conflicting rules**: rules that `unclear` patterns point at, with a rewording. Call out rules that contradict each other.
9. **Rule reductions**: read every rules file in full, whatever the findings say, and propose how to make the set smaller and clearer:
   - rules that say the same thing in two places, within a file or across files: say which copy to keep;
   - bloated rules: long explanations or lists of examples that could be one or two lines; give the shorter wording;
   - narrow edge-case rules a broader rule already covers, often added to patch one finding;
   - rules a lint setting or check script now enforces;
   - rules behind findings authors often dispute;
   - poor structure: rules under the wrong heading or in the wrong file, headings that should be merged or split, Checklist lines that don't match the rules below them;
   - fixed rules that would be better as a judgement, and procedures that could be a goal and its reason.

   For each, say exactly what to do. Don't propose dropping a rule just because no finding cites it: it may be working. Do propose trimming its wording if it's longer than it needs to be.

10. **Proposed skill changes**: read the agents in `.ai/agents/` and the `SKILL.md` of each skill in `.ai/skills/` that writes or reviews code, and of those that write or review specs and stories if there are wrong assumptions. Propose the skill changes the themes call for, such as a check of finished work, and cuts to what current models no longer need: emphatic wording, verification rituals, review steps partway through, instructions to write out reasoning, mandatory delegation to sub-agents, and step lists where only the goal and the checks on finished work matter. For each: the skill or agent, the exact change, and why. Applying makes these, so give the exact change, and keep to the ones that matter most.

11. **Docs & AGENTS.md changes**: read what loads into the agent's context on every task: `AGENTS.md` and `.claude/CLAUDE.md` here, and any `AGENTS.md` or `CLAUDE.md` in the submodules. Propose cuts to what duplicates the rules or a skill, what the agent can find by reading the code, what's out of date, and the anti-patterns listed in Proposed skill changes, with the exact wording for `AGENTS.md`: applying makes those. Then read the docs that `AGENTS.md`, a `CLAUDE.md`, a rule or a skill links to: those are the docs coding agents read, as they rarely open others. Propose the fix for what in them is out of date against the code, contradicts a rule, skill or another linked doc, or duplicates one, with the exact wording: applying makes those too. Leave other docs alone.

12. **Not enough evidence yet**: patterns that look likely to recur but are seen in too few PRs or branches so far to meet the bar in Proposed rule changes. Leave out anything more evidence wouldn't change, such as a problem CI already catches.

If there's too little to show a theme yet, say so in one line, still account for What people raised and Wrong assumptions, then skip to Rule reductions and the sections after it, which don't need findings.

In `notes`, say briefly anything about this analysis itself that got in your way or could be better: a tool you needed but weren't allowed, input that was missing or confusing, or instructions here that were unclear or conflicting. Leave it empty if nothing did.

In `renames`, list every rule your proposals would move, rename, merge into another or drop, and every missing rule above you can place, as `{ "from": "<file> > <heading>", "to": "<file> > <heading>" }`, with `to` null for a rule that's dropped, and `"repo": "impact-assessor"` as well for one in that repo's rules (`from` and `to` still name the file alone). Write each heading exactly as it reads, or would read, in the file. Saved findings cite rules by these names, so once the proposals are applied the renames keep each rule's findings together. Leave `renames` empty if nothing moves.
