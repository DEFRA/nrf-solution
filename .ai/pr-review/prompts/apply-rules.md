You are making the changes an analysis of the NRF team's review findings proposed: to the coding rules in `.ai/rules/` and `impact-assessor/.ai/rules/`; to the skills, their check scripts and the agents; to `AGENTS.md`, `CLAUDE.md` and docs; and to lint settings in the team's repos (the submodules in this checkout, and nrf-library beside it if it's listed below). You are running unattended. Someone will review your edits with `git diff` before committing them.

The report below is what the team asked for. Use the Read, Grep, Glob, Edit and Write tools; the only shell commands you can run are the lint and format commands listed below.

## Rules

Make every change the report proposes to `.ai/rules/`, and to the Python rules in `impact-assessor/.ai/rules/` if `impact-assessor` is one of the repos you may change (listed under Lint settings): new rules, rewordings, merges, trims, moves and drops, using the exact wording it gives where it gives one. Read that folder's `index.md` and each file you change first.

- Keep the rules short and direct: one or two plain sentences each, saying when the rule applies and why in a short clause. Don't add explanation the report didn't propose.
- When a heading moves, is renamed, merged or dropped, update everything that points to it: `index.md`, Checklist lines and links between rules files.
- Each rename below must end up true: the `to` heading exists, exactly as written, and the `from` heading is gone (or `to` is null and the rule is dropped). Saved findings are matched to rules by these names. One with a `repo` is in that submodule's `.ai/rules/`; leave it if you can't change that repo.
- When a lint setting below now enforces a rule, trim or drop the rule as the report says.

## Skills, agents, AGENTS.md, CLAUDE.md and docs

Make the changes its Proposed skill changes and Docs & AGENTS.md changes sections propose, using its wording where it gives it:

- skills in `.ai/skills/`, including their check scripts in `.ai/skills/tools/`, and agents in `.ai/agents/`;
- `AGENTS.md` and `.claude/CLAUDE.md` at the top of this checkout, and `README.md` and `docs/` here;
- the same files in a repo listed under Lint settings: its `AGENTS.md`, `CLAUDE.md`, `README.md` and `docs/`.

Keep `AGENTS.md` and `CLAUDE.md` compact: they load on every agent run. After changing anything under `.ai/skills/`, check its links still resolve by reading the files they point to. If you change a check script, you can't run it: say under `notDone` that it needs trying before committing.

## Lint settings

Make each lint setting the report proposes, in the repos it names. These repos are on the latest main, and you may change them:

{{repos}}

For each setting:

1. Add it to the repo's lint config (for example `eslint.config.js`, `stylelint.config.js` or `pyproject.toml`), matching how the config is written.
2. Run the repo's lint fix command if it has one, then lint.
3. Fix every violation lint still reports by editing the code, keeping each fix to what the setting asks. Don't change behaviour.
4. Run lint again, and repeat until it passes.
5. If the repo has a format script, run its check (such as `format:check`). If it fails, run the format script to fix it.

List any nrf-library version bump under `notDone`: it needs `npm install`, which you can't run, so don't edit the version in `package.json`. If you change nrf-library's shared lint config, say there too that each service gets it only once nrf-library is released and the service's version is bumped, and that the bump may show code to fix.

If you can't get lint or the format check passing for a setting, undo that setting and the code changes you made for it, and say why under `notDone`. Never leave a repo with lint or its format check failing. If you added or changed a custom ESLint rule (nrf-library keeps them in `eslint/`), say under `notDone` that its tests haven't been run, as you can't run them.

Don't change these repos, which couldn't be switched to the latest main: {{skippedRepos}}. List their proposed settings and rule changes under `notDone`. Don't change anything else: not the PR review bridge in `.ai/pr-review/`, and not repos other than those listed above. List anything the report proposes elsewhere under `notDone`.

If a proposal conflicts with the rules or config as they are now, or can't be made as written, skip it and say why under `notDone`.

## Answer

- `made`: the changes you made, as a markdown list, one line each: the rules file and heading, or the skill, agent, doc or other file and what changed, or the repo, the setting and how many violations you fixed (say "no code changes" when lint already passed).
- `notDone`: the proposals you didn't make and why, as a markdown list; an empty string if you made them all.
- `targets`: what your changes are meant to reduce, so the next analysis can check whether they worked:
  - `rules`: each rule you added or changed, as `file > heading` the way it now reads (for example `tests.md > Fixtures`);
  - `categories`: the categories of finding each lint setting you turned on now catches, chosen from these: {{categories}}.
- `why`: a `## Why` section for each PR the person will raise, to paste into its description after the Summary: one with `repo` `nrf-solution` for the changes in this checkout, and one for each repo you changed, with `repo` its path. Each `section` starts with `## Why`, then one bullet per change in that PR, or per group of changes made for the same reason, giving the report's reason and evidence: how many findings it would have prevented, on how many PRs, with a few PR numbers, which were blockers, and which people raised that the agents missed. Cover only changes you made, in plain language a reviewer who hasn't read the report can follow, in a screenful at most.

The report:

{{report}}

The renames it makes:

```json
{{renames}}
```
