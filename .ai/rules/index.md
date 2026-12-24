# Coding Rules

Specific coding standards, patterns, and conventions for this project.

- [Tests](./tests.md)
- [Javascript](javascript.md)
- [Python](python.md)
- [HTML](./html.md)
- [Styles](./styles.md)

## Every change

- Keep one source for each rule, value and piece of logic: reuse the shared helper, fixture, Joi fragment, formatter or constant (from `nrf-library` when two repos need it), and extract one when a second copy appears. Copies drift apart silently.
- Finish a change everywhere it reaches: when you add, extract, rename or change something, update every copy, caller, fixture, test and doc that depends on it, in other repos too, in the same change. A shared version left beside an old copy is still duplication.
