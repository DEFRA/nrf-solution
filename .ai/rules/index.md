# Coding Rules

Specific coding standards, patterns, and conventions for this project.

- [Tests](./tests.md)
- [Javascript](javascript.md)
- [Python](python.md)
- [HTML](./html.md)
- [Styles](./styles.md)

## Every change

- Keep one source for each rule, value, piece of logic and explanation: reuse the shared helper, fixture, Joi fragment, formatter or constant (from `nrf-library` when two repos need it), extract one when a second copy appears, and explain a decision once, where a reader looks first, pointing to it elsewhere. Copies drift apart silently.
- Finish a change everywhere it reaches: when you add, extract, rename or change something, update every copy, caller, fixture, test and doc that depends on it, in other repos too, in the same change. A shared version left beside an old copy is still duplication.
- Build for the cases the ticket, spec and code show can happen. Before writing code for one they don't (a value changing after it's saved, a record missing, records chaining) or relying on a fact about another system (a database name or grant, an upstream's headers, browser behaviour), check it in the code, data or docs, or ask: a guessed case adds code to maintain and often can't happen.
- Pin git dependencies such as `nrf-library` to a released tag, never a branch or an unmerged PR's commit, which can change or vanish; a security fix to a dependency goes to every repo with the vulnerable version.
