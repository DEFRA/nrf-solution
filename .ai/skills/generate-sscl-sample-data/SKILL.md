---
name: generate-sscl-sample-data
description: Generate SSCL sample / test data files for the NRL (NRF) customer and invoice interfaces — pipe-delimited `rainv_NRLCUST_yyyymmddhhmiss.dat` and `rainv_NRLINV_yyyymmddhhmiss.dat`. TRIGGER when asked to create, generate or refresh SSCL / SOP sample data, test files, customer files, invoice files, credit notes or debit memos for SIT, UAT or connectivity testing, or to produce a file with a specific scenario (e.g. "50 customers with 3 credit notes").
argument-hint: "[what to generate, e.g. 20 customers, 30 invoices, 2 credits]"
allowed-tools: Bash, Read, Edit
---

## What this does

Runs `generate-sample-data.mjs` in `sscl-file-generator`. The script builds a
matching customer file and invoice file from the spec modules (`sscl-customer-spec.js`,
`sscl-invoice-spec.js`, `sscl-common.js`), validates the written text against the Joi schemas,
and exits with code 1 if validation fails.

## Steps

1. Turn the request into options (table below). Use the defaults for anything not asked for; do not ask.
2. Run it. Run from the repo root on Node 24 (run `nvm use` in a submodule first). If `sscl-file-generator/node_modules` is
   missing, run `npm ci --prefix sscl-file-generator` first.

   ```
   node sscl-file-generator/generate-sample-data.mjs <options>
   ```

3. Report the two file paths, batch IDs, counts and total that the script prints. If it exits with
   code 1, report the validation error as printed; do not hand over the files.

## Options

| Option | Default | Use when |
| --- | --- | --- |
| `--customers <n>` | 10 | Number of customer lines |
| `--invoices <n>` | same as customers | Number of invoice transactions |
| `--max-lines <n>` | 3 | Maximum lines per invoice (1..n, random) |
| `--credits <n>` | 0 | Credit notes fully reversing the first n invoices; cannot exceed `--invoices` |
| `--debit-memos <n>` | 0 | Single-line debit memos |
| `--sequence <n>` | 1 | A second or later batch: changes batch IDs and transaction numbers |
| `--first-customer <n>` | 123456 | First customer number after `NRL-` |
| `--date <yyyy-mm-dd>` | today (UTC) | Batch date, transaction date and file name date |
| `--time <hh:mm:ss>` | now (UTC) | Time in the file names |
| `--date-format <example or spec>` | example | Invoice file: `example` = `DD-Mon-YYYY`, `spec` = `DD-MON-YYYY`. The customer file always uses `DD-MON-YYYY` |
| `--seed <n>` | 1 | Different data for the same options; same seed gives identical files |
| `--eol <lf or crlf>` | lf | Line ending |
| `--bom` | off | UTF-8 BOM, as the first SSCL example files had |
| `--out <dir>` | `./sample-data` | Output folder |

"Like the SSCL example file" means `--eol crlf`.

## Rules

- File names carry the date and time to the second (UTC), so each run writes new files; both files in
  a run share one timestamp. For several batches, use a different `--sequence` each.
- Batch IDs must never repeat for files actually sent to SSCL. Ask which sequence to use if the
  files are going to SSCL and the user has not said; for local use, default to 1.
- The data is fictional (`example.com` emails, `01632 960xxx` phones). Never put real customer data
  into the script or the output.
- Fixed values (`NRL Standard`, `UK OUT OF SCOPE`, `NRL001`, salesperson `99999999`) live in
  `DEFAULTS` at the top of the script. Change them there only when the user asks.
- For a scenario the options cannot express (a specific customer name, a deliberately invalid file,
  a new memo line), edit `generate-sample-data.mjs` rather than hand-editing the `.dat` output, so
  the trailer counts stay correct. For a deliberately invalid file, say plainly which rule it breaks.
- The field-level specs live only in Confluence, the source of truth; never copy them into this
  public repo. When a question needs a field rule (length, mandatory, format, allowed values), or
  before changing a spec module, read the current page with the `util-read-confluence-page` skill:
  - Customer file: https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607044920/Customer+Interface+Technical+Details
  - Invoice file: https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607077703/Invoice+Interface+Technical+Details

  If the page and the spec module disagree, tell the user and follow the page only after they agree.
- If a field layout changes, change the spec modules, not the generator; then confirm the SSCL
  example files still round-trip: `node sscl-file-generator/validate-examples.mjs <customer.csv> <invoice.csv>` from
  the repo root. Ask the user for the paths: the example files are not in this public repo.

## Reference

- Flow, business rules and open questions (Confluence): [SSCL Integration - NRL Customer and Invoice Interfaces](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6646694132/SSCL+Integration+-+NRL+Customer+and+Invoice+Interfaces).
- Field-level specs (Confluence): [customer](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607044920/Customer+Interface+Technical+Details), [invoice](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607077703/Invoice+Interface+Technical+Details).
