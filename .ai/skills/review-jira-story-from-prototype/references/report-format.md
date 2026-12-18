# Report format

Use exactly this structure, with the rules in [jira-review-common.md](../../references/jira-review-common.md).

```
## <KEY> - <summary>
Page type: <copied from the ticket's `*Page type*:` line, not inferred>

### Structure
<n>. [**Blocker** - ]<element> - <problem, in a few words>[. Suggest: <fix>]

### Wording
<n>. [**Blocker** - ]<AC prefix> - <problem>. Suggest: <fix>

### Scenario set
<n>. <missing or unexpected scenario>[. Suggest: <fix>]

### Links and Page URLs
<n>. [**Blocker** - ]<AC prefix or row> - <problem>. Suggest: <fix>

### NFRs
<n>. Missing: <category> - no exclusion note

### Distinctness
<n>. <AC prefix> / <AC prefix> - <overlap>. Suggest: <merge / distinguishing condition>

Verdict: <Fail (n blockers) | Pass with comments | Pass>. Nothing to report for: <omitted sections>.
```
