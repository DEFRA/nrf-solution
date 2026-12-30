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

Then say what the change was checked against:

```
### Requirements
Checked against NRF2-1234 and its spec, [Capacity check (feature)](https://...).
```

If something was missing, say so instead, addressed to the user:

- **No spec linked:** "Checked against NRF2-1234 only, as it doesn't link to a feature spec. **Question for the user (main agent: always pass this on):** which Confluence feature page does it belong to? Please link it from the ticket, so reviews can check against it." If they give a page, the main agent runs this review again with its URL as a parameter.
- **No spec linked, for a bug fix, tech debt or other technical work:** "Checked against NRF2-1234, a bug fix, so it needs no feature spec." Don't ask for one.
- **No ticket found, or a script failed:** say which, with the error, and that the change wasn't checked against its requirements. For missing credentials, point to `docs/ai/atlassian-credentials.md`.

This section is for the user: leave it out of anything posted to GitHub.

End with a one-line summary: total files reviewed, total blockers, total suggestions, total nits. After it, on a line of its own, name the model that did the review by its exact ID, without any context window suffix such as `[1m]`: `_Reviewed by <model-id>_`. Leave it out if you don't know your model.
