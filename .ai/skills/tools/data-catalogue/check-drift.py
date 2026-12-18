#!/usr/bin/env python3
"""Compare the tables in the NRF Data Catalogue's Data Dictionary with the live databases.

    python3 .ai/skills/tools/data-catalogue/check-drift.py "NRF Data Catalogue_V0.1.xlsx"

Needs the local databases up (run tools/db/ensure-up.sh first). Reports both directions per
database: tables in the DB that nobody catalogued, and catalogued tables that no longer exist.
Table names only: check the columns of any table you are touching by hand.
"""
import json
import pathlib
import runpy
import subprocess
import sys

here = pathlib.Path(__file__).resolve().parent
sheet = runpy.run_path(str(here.parent / 'xlsx' / 'read-sheet.py'))['sheet']
dump = here.parent / 'db' / 'schema-dump.mjs'

rows = sheet(sys.argv[1], 'Data Dictionary')
hdr = rows[0]
ti, di = hdr.index('Table'), hdr.index('Database')
catalogued = {(r[di], r[ti]) for r in rows[1:] if len(r) > ti and r[ti]}

for db in ('nrf_backend', 'nrf_impact'):
    out = subprocess.run(['node', str(dump), db, '--tables-only'], capture_output=True, text=True, check=True).stdout
    live = set(json.loads(out)['tables'])
    doc = {t for (d, t) in catalogued if d == db}
    print(db, 'in DB not catalogued:', sorted(live - doc))
    print(db, 'catalogued not in DB:', sorted(doc - live))
