# Report format

Use exactly this structure, with the rules in [jira-review-common.md](../../references/jira-review-common.md). The Prototype links section always gets its one-line status and is not numbered.

```
## <KEY> — <summary>
Compared with: <keys scanned, comma-separated>   (note any skipped or unfetchable)

### Prototype links
- All prototype links are dev-ready.   (or, if not: <url or label> — <why not dev-ready>)

### Testability
<n>. [**Blocker** — ]<AC prefix> — <why, in a few words>. Suggest: <fix>

### Duplication
<n>. <where> — <what repeats>. Suggest: <cut / merge>

### Page URLs
<n>. Remove: <url> — <why>
<n>. <AC prefix> — application URL in AC; use page title "<title>" and keep URL in page URLs only
<n>. [**Blocker** — ]Missing: <page> — <why needed>

### Redundancy
<n>. <section> — remove (<reason>)

### Consistency with related tickets
<n>. [**Blocker** — ]<KEY> — <inconsistency>

### Other
<n>. [**Blocker** — ]<one-liner>

Verdict: <Fail (n blockers) | Pass with comments | Pass>. Nothing to report for: <omitted sections>.
```
