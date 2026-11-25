import joi from 'joi'

export const FIELD_DELIMITER = '|'
export const SSCL_SOURCE = 'NRL'
export const CUSTOMER_REF_PREFIX = 'NRL-'
export const RECORD_TYPE = Object.freeze({ HEADER: 'B', LINE: 'L', TRAILER: 'T' })

// A pipe or line break in a value would shift every later column or split the record
const NO_DELIMITER_OR_LINE_BREAK = /^[^|\r\n]*$/

export const text = (max) =>
  joi.string().max(max).pattern(NO_DELIMITER_OR_LINE_BREAK, { name: 'no pipe or line break' })
export const optionalText = (max) => text(max).allow('')
export const money = joi.number().precision(2)
export const customerRef = text(240).pattern(new RegExp(`^${CUSTOMER_REF_PREFIX}`))

// Spec says DD-MON-YYYY; the SSCL example files have used DD-Mon-YY and DD-Mon-YYYY, so accept any case and both year lengths
export const oracleDate = joi
  .string()
  .pattern(/^\d{2}-(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)-(\d{2}|\d{4})( \d{2}:\d{2}:\d{2})?$/i)

/**
 * @typedef {object} FieldSpec
 * @property {string} key - camelCase property name on the record object
 * @property {string} column - SOP column name from the interface spec
 * @property {import('joi').Schema} schema
 */

/**
 * A column SOP derives or ignores; it must be sent empty to keep positions aligned.
 * @param {string} key
 * @param {string} column
 * @returns {FieldSpec}
 */
export const blankField = (key, column) => ({ key, column, schema: joi.string().valid('') })

/**
 * @param {FieldSpec[]} fields
 * @returns {import('joi').ObjectSchema}
 */
export const toObjectSchema = (fields) =>
  joi.object(Object.fromEntries(fields.map(({ key, schema }) => [key, schema])))

/**
 * Serialises a record as one pipe-delimited line in SOP column order.
 * @param {object} params
 * @param {FieldSpec[]} params.fields
 * @param {Record<string, string | number | undefined>} params.record
 * @param {boolean} [params.trailingDelimiter] - the invoice file ends header and trailer records with a pipe
 * @returns {string}
 */
export const toDelimitedLine = ({ fields, record, trailingDelimiter = false }) => {
  const line = fields.map(({ key }) => String(record[key] ?? '')).join(FIELD_DELIMITER)
  return trailingDelimiter ? `${line}${FIELD_DELIMITER}` : line
}

/**
 * @param {object} params
 * @param {{ batchId: string }} params.header
 * @param {{ batchId: string }[]} params.records
 * @returns {boolean}
 */
export const sharesHeaderBatchId = ({ header, records }) =>
  records.every((record) => record.batchId === header.batchId)
