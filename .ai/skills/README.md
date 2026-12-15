# Skills

Skills load progressively: only each skill's `name` and `description` are always in context, `SKILL.md` loads when it is triggered, and everything else loads on demand.

| Where | What | Loaded |
| --- | --- | --- |
| `<skill>/SKILL.md` | Trigger, parameters, workflow skeleton, judgement calls. Aim for about 100 lines | when the skill triggers |
| `<skill>/references/*.md` | Detail only that skill needs: checklists, report templates, rare modes, failure modes | when a pointer in `SKILL.md` says to |
| `references/*.md` | Detail shared by several skills (Jira markup, local Postgres, browser rules, per-repo PR run) | when a pointer says to |
| `tools/**` | Scripts for deterministic steps. Run them; don't rewrite them | when run |

Rules:

- Every pointer says when to read the file ("if an AC links a prototype, read …"). Point one level deep: a reference doesn't send the reader to another reference for the same task.
- A rule lives in one place. If two skills need it, move it to `references/` and link it from both. Shared references in `docs/ai/` (`ac-testability.md`, `jira-story-structure.md`, `non-functional-requirements.md`, `atlassian-credentials.md`) are also read by agents and humans; leave them there.
- If a step is deterministic (a query, a version lookup, a branch name), make it a script in `tools/` instead of prose.
- Links are relative: `../references/x.md` from a `SKILL.md`, `../../references/x.md` from a skill's `references/`, and `../../../docs/ai/x.md` / `../../../../docs/ai/x.md` for `docs/ai`.
- Run `node .ai/skills/tools/check-skill-links.mjs` after changing anything here. It fails on broken links and unlinked reference files, and warns when a `SKILL.md` goes over 120 lines. It skips links into submodules, so it works without `--recurse-submodules`. This repo has no CI or shared hook for it, so run it by hand (AGENTS.md says when).
