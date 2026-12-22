# Output format

For each file with findings:

```
### path/to/file.js

**Blockers**
- Line 42: `logger.error('message')` — first param must be an error instance, not a string

**Suggestions**
- Line 10: function `doThing` has 4 primitive params — consider using an object param

**Nits**
- Line 3: imports aren't grouped as the other files group them
```

If a file has no findings, omit it from the report.

After the per-file findings, if the searches in step 6 of SKILL.md found matches you decided not to report, add a section. Group matches that share a reason:

```
### Matches not reported
- `'draw'` (6 test files): an option value, not test data
```

If there are none, omit this section.

End with a one-line summary: total files reviewed, total blockers, total suggestions, total nits. After it, on a line of its own, name the model that did the review by its exact ID, without any context window suffix such as `[1m]`: `_Reviewed by claude-opus-5-6_`. Leave it out if you don't know your model.
