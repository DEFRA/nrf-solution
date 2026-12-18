# Reading the workbook and checking it against the code

`.ai/skills/tools/xlsx/read-sheet.py` reads any sheet with no dependencies and no
install step, which matters because the file is read from a Downloads folder,
not from a project with a virtualenv.

```bash
python3 .ai/skills/tools/xlsx/read-sheet.py "NRF Data Catalogue_V0.1.xlsx" "Data Dictionary"
```

Output is pipe-separated rows, header first. Import `sheet(path, name)` from it
for anything more involved.

Do not rewrite this from scratch. Two things silently return nothing: the
`Relationship` attribute order varies by writer (openpyxl emits `Type`,
`Target`, `Id`), and this workbook has **no** `sharedStrings.xml` — its cells
are inline strings, so assuming that part exists raises `KeyError`.

## Checking it against the code

The schema is the part of the catalogue that goes stale, because it is derived
from code that keeps moving. **Check it against the live database**, not against
the migrations — see [local-postgres](../../references/local-postgres.md) for how the databases
are brought up and queried.

Run `.ai/skills/tools/db/ensure-up.sh` (see [local-postgres](../../references/local-postgres.md)), then:

```bash
python3 .ai/skills/tools/data-catalogue/check-drift.py "NRF Data Catalogue_V0.1.xlsx"
```

Report both directions. A table in the database that nobody catalogued is a
governance gap; a catalogued table that no longer exists means the register
describes something that was dropped.

Also check the **columns** of any table you are touching, not just the table
names — the failure this guards against was column-level (see Gap G14).

## Pinned source commits

The `Source Commits` sheet records the exact SHA of every submodule at
generation time. The ~1,180 `file:line` references only resolve against those
commits — line numbers move within days on the default branch.

Roughly half the references have no repo prefix (`src/config.js:146` rather than
`backend/src/config.js:146`). The rule, stated on that sheet: **a bare path is
relative to the submodule named in that row's `Service` column.**

Compare the pinned SHAs against `git submodule status`. If they have moved, the
references may point at lines that have shifted — say so rather than resolving
them against the current branch.

