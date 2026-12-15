#!/usr/bin/env node
// Dump the live schema of an application database as JSON: tables, columns, primary keys,
// foreign keys, indexes and CHECK constraints. Input for generate-db-diagram and drift checks.
// Usage: node .ai/skills/tools/db/schema-dump.mjs <nrf_backend|nrf_impact> [--tables-only]
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const psql = join(dirname(fileURLToPath(import.meta.url)), 'psql.sh')
const db = process.argv[2]
const tablesOnly = process.argv.includes('--tables-only')
if (!['nrf_backend', 'nrf_impact'].includes(db)) {
  console.error('usage: schema-dump.mjs <nrf_backend|nrf_impact> [--tables-only]')
  process.exit(2)
}

// Bookkeeping and PostGIS internals. Whole schemas (tiger, topology) are excluded by filtering on public.
const EXCLUDED = [
  'databasechangelog',
  'databasechangeloglock',
  'alembic_version',
  'spatial_ref_sys',
  'geometry_columns',
  'geography_columns',
  'raster_columns',
  'raster_overviews'
]
const SCHEMA = 'public'

// Each query returns its rows as one JSON array, so values containing '|' or line breaks (generated
// column expressions, multi-line CHECK constraints) survive intact. Don't split psql's text output.
const rows = (sql) => {
  const text = execFileSync(psql, [db, `SELECT coalesce(json_agg(t), '[]'::json) FROM (${sql}) t`], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
  return JSON.parse(text)
}

const inTables = `table_name IN (SELECT tablename FROM pg_tables WHERE schemaname='${SCHEMA}')`
const keep = (table) => !EXCLUDED.includes(table)

const tables = rows(`SELECT tablename AS table FROM pg_tables WHERE schemaname='${SCHEMA}' ORDER BY 1`)
  .map((r) => r.table)
  .filter(keep)
const out = { database: db, schema: SCHEMA, tables }
if (tablesOnly) {
  console.log(JSON.stringify(out, null, 2))
  process.exit(0)
}

out.columns = rows(`SELECT table_name AS "table", column_name AS "column", data_type AS "dataType", udt_name AS udt,
    is_nullable = 'YES' AS nullable, column_default AS "default",
    CASE WHEN is_generated = 'ALWAYS' THEN generation_expression END AS generated
  FROM information_schema.columns WHERE table_schema='${SCHEMA}' AND ${inTables} ORDER BY table_name, ordinal_position`).filter((r) =>
  keep(r.table)
)

out.primaryKeys = rows(`SELECT kcu.table_name AS "table", kcu.column_name AS "column"
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
  WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema='${SCHEMA}' ORDER BY kcu.table_name, kcu.ordinal_position`).filter((r) =>
  keep(r.table)
)

out.foreignKeys = rows(`SELECT tc.table_name AS child, kcu.column_name AS "childColumn", ccu.table_name AS parent,
    ccu.column_name AS "parentColumn", rc.delete_rule AS "onDelete"
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
  JOIN information_schema.constraint_column_usage ccu ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
  JOIN information_schema.referential_constraints rc ON tc.constraint_name = rc.constraint_name
  WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='${SCHEMA}' ORDER BY tc.table_name`).filter((r) =>
  keep(r.child)
)

out.indexes = rows(`SELECT tablename AS "table", indexname AS name, indexdef AS definition
  FROM pg_indexes WHERE schemaname='${SCHEMA}' ORDER BY tablename, indexname`).filter((r) => keep(r.table))

out.checks = rows(`SELECT rel.relname AS "table", con.conname AS name, pg_get_constraintdef(con.oid) AS definition
  FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid JOIN pg_namespace n ON n.oid = rel.relnamespace
  WHERE con.contype = 'c' AND n.nspname = '${SCHEMA}' ORDER BY rel.relname, con.conname`).filter((r) => keep(r.table))

console.log(JSON.stringify(out, null, 2))
