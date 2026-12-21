# Output format

For each file with findings:

```
### path/to/file.js

**Blockers**
- Line 42: `logger.error('message')` — first param must be an error instance, not a string

**Suggestions**
- Line 10: function `doThing` has 4 primitive params — consider using an object param
```

If a file has no findings, omit it from the report.

After the per-file findings, if the searches in step 6 of SKILL.md found matches you decided not to report, add a section. Group matches that share a reason:

```
### Matches not reported
- `'draw'` (6 test files): an option value, not test data
```

If there are none, omit this section.

Next, if any rules were updated in step 8 of SKILL.md, add a section:

```
### Rule updates
- .ai/rules/javascript.md: added "<short rule summary>" (prevents: <finding>)
```

If no rule changes were warranted, omit this section.

End with a one-line summary: total files reviewed, total blockers, total suggestions, total rules updated.
