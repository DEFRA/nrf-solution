Audit the instructions this checkout gives coding agents, for what current models no longer need. Read-only: don't edit any file.

Read `AGENTS.md`, `.claude/CLAUDE.md`, everything in `.ai/rules/` and `.ai/agents/`, and the `SKILL.md` of each skill in `.ai/skills/` with the files it links to. Audit only these, which the team shares: not anyone's own instructions, or any outside this checkout.

Look for instructions that:

- tell the model to do what it does anyway, such as to think step by step, be careful, double-check its work or follow conventions it can see in the code;
- were written around an older model's faults, such as capitals, repetition or threats to make it comply, or steps too small to need spelling out;
- contradict each other, or say the same thing in two places;
- describe what no longer exists: check that the files, commands and names they give are really here;
- load on every task but matter only to some, so belong in a skill or a linked file;
- are too vague to act on, or so narrow they fit one past case.

Leave alone what a model can't know or work out: the team's own conventions, decisions, commands and reasons.

Answer in markdown, with no preamble. For each finding, give the file and heading, quote the words, say which of these it is and why, and give the exact change: cut, or the new wording. Put those that save or fix most first. End with the files you read and found nothing in, on one line.
