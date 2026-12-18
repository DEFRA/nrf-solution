---
name: data-catalogue
description: Work on the NRF Data Catalogue — the data asset register describing every data asset the service produces, consumes, stores or transmits, against Defra Minimum Metadata V0.3. TRIGGER when asked to update, review, extend or check the catalogue or data dictionary; when a migration adds or removes a table; when a reference layer is onboarded or retired; or when a new external integration is added. Also covers checking the workbook for drift against the code.
allowed-tools: Bash, Read, Write, Glob, Grep
---

## What the catalogue is

The data asset register for the **Nature Restoration Levy (NRL)** service: every
data asset the service produces, consumes, stores or transmits, described
against **Defra Minimum Metadata V0.3** so it is interoperable with the Defra
Enterprise Data Catalogue (EDC) and the ESDA register.

> **NRF and NRL.** The service was renamed from Nature Restoration *Fund* to
> Nature Restoration *Levy*, and quote references now read `NRL-nnnnnn`
> (changeset `2.9`). The old name survives in identifiers that were not renamed
> with it, and these must be left alone: the repositories (`nrf-solution`,
> `nrf-backend`, `nrf-impact-assessor`, …), the databases (`nrf_backend`,
> `nrf_impact`), the Jira project key (`NRF2-`), and the workbook's own filename
> (`NRF Data Catalogue_V0.1.xlsx`). Do not blanket-rename — check whether a
> given `NRF` is prose or an identifier.

**The workbook is not in this repository.** It is maintained in SharePoint (`.gitignore` carries `NRF Data Catalogue*.xlsx`). Always download a fresh copy; if you can't reach it, ask the user rather than working from a stale file. Links, version handling and the sheet list: [workbook-location.md](references/workbook-location.md). Read it before opening the workbook.

## The rule that matters most

**Every value is `confirmed`, `inferred` or `TBC`.**

- `confirmed` — cite the evidence as `file:line`.
- `inferred` — state the reasoning *and* what would confirm it.
- `TBC` — name who would know. **A `TBC` is a correct answer.**

This exists because an earlier draft asserted facts the repository does not
contain: it named a supplier for nine reference layers when a repo-wide search
finds that organisation mentioned once, in a test-data README. Inventing a
plausible value is worse than leaving it blank, because a register is used to
make decisions about data the team does not otherwise have visibility of.

If you cannot evidence it, do not write it. Say who to ask.

## Asset grain

One row in the register is a **governance decision**, not a physical table.

- Several tables are one asset when they share owner, retention rule, access
  decision and origin — the four `data_sync_*` tables are one audit mechanism,
  so one row.
- One table splits into several assets when different rows have different
  origins — `lookup_table` holds two logical datasets, so two rows.

The **Asset Grain** column states this per row so it can be audited rather than
inferred. When you add an asset, fill it in.

The Data Dictionary is the opposite: one row per **column**, physical, no
judgement. Keep the two straight — a new table always means new Data Dictionary
rows, but not necessarily a new register row.

## Reading and checking

- To read a sheet, or to check the catalogue against the live databases (a migration added or removed a table, a layer was onboarded), read [reading-and-drift.md](references/reading-and-drift.md). Tools: `.ai/skills/tools/xlsx/read-sheet.py`, `.ai/skills/tools/data-catalogue/check-drift.py`.
- When the catalogue changes it must be sent on, and known gaps (e.g. G14) are tracked: read [distribution-and-gaps.md](references/distribution-and-gaps.md) before finishing.

## When to update

Update — do not hand-patch around — whenever:

- a migration adds or removes a table or column,
- a reference layer is onboarded or retired,
- a new external integration is added,
- a retention, ownership or access decision is made that a `TBC` was waiting on.

The Data Dictionary is the sheet that moves most often; the register moves only
when a *governance* boundary changes.
