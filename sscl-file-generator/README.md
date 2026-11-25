# SSCL file generator

Generates a matching pair of sample SSCL files for the NRL customer and invoice interfaces, and validates them:

- `rainv_NRLCUST_yyyymmddhhmiss.dat` (customers)
- `rainv_NRLINV_yyyymmddhhmiss.dat` (invoices, credit notes and debit memos)

All generated data is fictional. Never add real customer data to the scripts or the output.

## Set up

Needs Node 24. From the repo root:

```
npm ci --prefix sscl-file-generator
```

## Generate files

```
node sscl-file-generator/generate-sample-data.mjs --customers 20 --invoices 30 --credits 2
```

Files are written to `./sample-data` (gitignored). The script prints each file's path, batch ID and counts, and exits with code 1 if validation fails.

For the same output format as the SSCL example files, add `--eol crlf`.

| Option | Default | Description |
| --- | --- | --- |
| `--customers <n>` | 10 | Number of customer lines |
| `--invoices <n>` | same as customers | Number of invoice transactions |
| `--max-lines <n>` | 3 | Maximum lines per invoice |
| `--credits <n>` | 0 | Credit notes fully reversing the first n invoices; cannot exceed `--invoices` |
| `--debit-memos <n>` | 0 | Single-line debit memos |
| `--sequence <n>` | 1 | Batch sequence: changes batch IDs and transaction numbers |
| `--first-customer <n>` | 123456 | First customer number after `NRL-` |
| `--date <yyyy-mm-dd>` | today (UTC) | Batch date, transaction date and file name date |
| `--time <hh:mm:ss>` | now (UTC) | Time in the file names |
| `--date-format <example or spec>` | example | Invoice file: `example` = `DD-Mon-YYYY`, `spec` = `DD-MON-YYYY`. The customer file always uses `DD-MON-YYYY` |
| `--seed <n>` | 1 | Same options and seed give identical files |
| `--eol <lf or crlf>` | lf | Line ending |
| `--bom` | off | Add a UTF-8 BOM |
| `--out <dir>` | `./sample-data` | Output folder |

- File names carry the date and time to the second (UTC), so each run writes new files. Both files in a run share one timestamp; a second run with the same `--date`, `--time` and `--out` overwrites the first.
- Never repeat a batch ID in files sent to SSCL: use a new `--sequence` each time.

## Run the tests

```
npm test --prefix sscl-file-generator
```

The unit tests cover the spec modules' schemas and serialisers. Run them after changing a spec module.

## Check the specs against the SSCL example files

```
node sscl-file-generator/validate-examples.mjs <customer.csv> <invoice.csv>
```

Run this after changing a spec module. It validates each file, checks that it regenerates identically, and exits with code 1 on failure. The example files are not in this public repo.

## Files

| File | Purpose |
| --- | --- |
| `sscl-common.js` | Shared constants and helpers |
| `sscl-customer-spec.js` | Customer file schemas and serialiser |
| `sscl-invoice-spec.js` | Invoice file schemas and serialiser |
| `generate-sample-data.mjs` | Sample file generator; fixed values are in `DEFAULTS` |
| `validate-examples.mjs` | Checks the specs against example files |
| `*.test.js`, `test-utils/fixtures.js` | Unit tests and their shared fixtures |

Change a field layout in the spec modules, not the generator. The field-level specs are in Confluence ([customer](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607044920/Customer+Interface+Technical+Details), [invoice](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6607077703/Invoice+Interface+Technical+Details)); check the current page before changing a module. Flow, business rules and open questions are in [Confluence](https://eaflood.atlassian.net/wiki/spaces/NRFDT/pages/6646694132/SSCL+Integration+-+NRL+Customer+and+Invoice+Interfaces). The [`generate-sscl-sample-data`](../.ai/skills/generate-sscl-sample-data/SKILL.md) skill runs this generator for you.
