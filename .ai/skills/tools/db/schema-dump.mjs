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

const rows = (sql) =>
  execFileSync(psql, [db, sql], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('|'))

const inTables = `table_name IN (SELECT tablename FROM pg_tables WHERE schemaname='${SCHEMA}')`
const keep = (t) => !EXCLUDED.includes(t)

const tables = rows(`SELECT tablename FROM pg_tables WHERE schemaname='${SCHEMA}' ORDER BY 1`)
  .map((r) => r[0])
  .filter(keep)
const out = { database: db, schema: SCHEMA, tables }
if (tablesOnly) {
  console.log(JSON.stringify(out, null, 2))
  process.exit(0)
}

out.columns = rows(`SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, is_generated, generation_expression
  FROM information_schema.columns WHERE table_schema='${SCHEMA}' AND ${inTables} ORDER BY table_name, ordinal_position`)
  .filter((r) => keep(r[0]))
  .map(([table, column, dataType, udt, nullable, def, generated, genExpr]) => ({
    table, column, dataType, udt, nullable: nullable === 'YES', default: def || null,
    generated: generated === 'ALWAYS' ? genExpr : null
  }))

out.primaryKeys = rows(`SELECT kcu.table_name, kcu.column_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
  WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema='${SCHEMA}' ORDER BY kcu.table_name, kcu.ordinal_position`)
  .filter((r) => keep(r[0]))
  .map(([table, column]) => ({ table, column }))

out.foreignKeys = rows(`SELECT tc.table_name, kcu.column_name, ccu.table_name, ccu.column_name, rc.delete_rule
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
  JOIN information_schema.constraint_column_usage ccu ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
  JOIN information_schema.referential_constraints rc ON tc.constraint_name = rc.constraint_name
  WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='${SCHEMA}' ORDER BY tc.table_name`)
  .filter((r) => keep(r[0]))
  .map(([child, childColumn, parent, parentColumn, onDelete]) => ({ child, childColumn, parent, parentColumn, onDelete }))

out.indexes = rows(`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='${SCHEMA}' ORDER BY tablename, indexname`)
  .filter((r) => keep(r[0]))
  .map(([table, name, definition]) => ({ table, name, definition }))

out.checks = rows(`SELECT rel.relname, con.conname, pg_get_constraintdef(con.oid)
  FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid JOIN pg_namespace n ON n.oid = rel.relnamespace
  WHERE con.contype = 'c' AND n.nspname = '${SCHEMA}' ORDER BY rel.relname, con.conname`)
  .filter((r) => keep(r[0]))
  .map(([table, name, definition]) => ({ table, name, definition }))

console.log(JSON.stringify(out, null, 2))
