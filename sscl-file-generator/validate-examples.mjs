import { readFileSync } from 'node:fs'
import { FIELD_DELIMITER } from './sscl-common.js'
import {
  customerFileSchema,
  customerHeaderFields,
  customerLineFields,
  customerTrailerFields,
  toCustomerFileLines
} from './sscl-customer-spec.js'
import {
  invoiceFileSchema,
  invoiceHeaderFields,
  invoiceLineFields,
  invoiceTrailerFields,
  toInvoiceFileLines
} from './sscl-invoice-spec.js'

const MAX_DIFFS_SHOWN = 3

// The first SSCL examples were spreadsheet exports with a BOM and stray commas at line ends; strip them if present
const readRows = (path) =>
  readFileSync(path, 'utf8')
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => row.replace(/,+$/, ''))

/**
 * @param {object} params
 * @param {import('./sscl-common.js').FieldSpec[]} params.fields
 * @param {string} params.row
 * @returns {Record<string, string>}
 */
const parseRecord = ({ fields, row }) => {
  const values = row.split(FIELD_DELIMITER)
  return Object.fromEntries(fields.map(({ key }, i) => [key, values[i] ?? '']))
}

/**
 * @param {object} params
 * @param {string} params.name
 * @param {string} params.path
 * @param {import('./sscl-common.js').FieldSpec[]} params.headerFields
 * @param {import('./sscl-common.js').FieldSpec[]} params.lineFields
 * @param {import('./sscl-common.js').FieldSpec[]} params.trailerFields
 * @param {import('joi').ObjectSchema} params.schema
 * @param {(file: { header: Record<string, string>, lines: Record<string, string>[] }) => string[]} params.toFileLines
 * @returns {boolean} whether the file is valid and regenerates identically
 */
const checkFile = ({ name, path, headerFields, lineFields, trailerFields, schema, toFileLines }) => {
  const rows = readRows(path)
  const header = parseRecord({ fields: headerFields, row: rows[0] })
  const lines = rows.slice(1, -1).map((row) => parseRecord({ fields: lineFields, row }))
  const trailer = parseRecord({ fields: trailerFields, row: rows.at(-1) })
  const { error } = schema.validate({ header, lines, trailer })
  console.log(`${name} validate: ${error?.message ?? 'OK'} (${lines.length} lines)`)

  const regenerated = toFileLines({ header, lines })
  const diffs = rows.map((row, i) => [row, regenerated[i]]).filter(([original, output]) => original !== output)
  const identical = diffs.length === 0 && regenerated.length === rows.length
  console.log(`${name} regenerated identical:`, identical, diffs.slice(0, MAX_DIFFS_SHOWN))
  return !error && identical
}

const [customerPath, invoicePath] = process.argv.slice(2)
if (!customerPath || !invoicePath) {
  console.error('Usage: node validate-examples.mjs <customer.csv> <invoice.csv>')
  process.exit(1)
}

const results = [
  checkFile({
    name: 'customer',
    path: customerPath,
    headerFields: customerHeaderFields,
    lineFields: customerLineFields,
    trailerFields: customerTrailerFields,
    schema: customerFileSchema,
    toFileLines: toCustomerFileLines
  }),
  checkFile({
    name: 'invoice',
    path: invoicePath,
    headerFields: invoiceHeaderFields,
    lineFields: invoiceLineFields,
    trailerFields: invoiceTrailerFields,
    schema: invoiceFileSchema,
    toFileLines: toInvoiceFileLines
  })
]
process.exitCode = results.every(Boolean) ? 0 : 1
