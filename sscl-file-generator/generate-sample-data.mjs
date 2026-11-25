#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { CUSTOMER_REF_PREFIX, FIELD_DELIMITER, RECORD_TYPE, SSCL_SOURCE } from './sscl-common.js'
import {
  customerFileSchema,
  customerHeaderFields,
  customerLineFields,
  customerTrailerFields,
  toCustomerFileLines
} from './sscl-customer-spec.js'
import {
  PRINTING_OPTION,
  TRANSACTION_CATEGORY,
  invoiceFileSchema,
  invoiceHeaderFields,
  invoiceLineFields,
  invoiceTrailerFields,
  toInvoiceFileLines
} from './sscl-invoice-spec.js'

const HELP = `Generates matching SSCL customer and invoice sample files from the spec modules.

Usage: node generate-sample-data.mjs [options]

  --customers <n>     Customer line records (default 10)
  --invoices <n>      Invoice transactions (default: same as --customers)
  --max-lines <n>     Maximum lines per invoice (default 3)
  --credits <n>       Credit notes that fully reverse the first n invoices (default 0)
  --debit-memos <n>   Single-line debit memos (default 0)
  --sequence <n>      Batch sequence; drives batch IDs and transaction numbers (default 1)
  --first-customer <n> First customer number after the NRL- prefix (default 123456)
  --date <yyyy-mm-dd> Batch / transaction date (default today, UTC)
  --time <hh:mm:ss>   Time in the file names, UTC (default now)
  --date-format <f>   Invoice date: example = DD-Mon-YYYY (default), spec = DD-MON-YYYY.
                      The customer file always uses DD-MON-YYYY
  --seed <n>          Random seed; same seed and options give identical files (default 1)
  --eol <lf|crlf>     Line ending (default lf)
  --bom               Prefix files with a UTF-8 BOM, as the first SSCL example files had
  --out <dir>         Output folder (default ./sample-data)
  --help              Show this help
`

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const FIRST_NAMES = ['Amelia', 'Oliver', 'Priya', 'Tomasz', 'Grace', 'Callum', 'Fatima', 'Rhys', 'Hannah', 'Kwame']
const LAST_NAMES = ['Hughes', 'Patel', 'Bennett', 'Nowak', 'Clarke', 'Okafor', 'Fraser', 'Whitfield', 'Marsh', 'Doyle']
const ORG_STEMS = ['Ashdown', 'Riverbank', 'Kestrel', 'Oakfield', 'Millbrook', 'Harrier', 'Stonebridge', 'Larkrise', 'Fenwick', 'Elmstead']
const ORG_SUFFIXES = ['Homes Ltd', 'Developments Ltd', 'Land and Property LLP', 'Construction Limited', 'Estates Ltd', 'Housing Association']
const STREETS = ['High Street', 'Station Road', 'Mill Lane', 'Church Road', 'Victoria Road', 'Kingsway', 'Orchard Close', 'Quay Street']
const SECOND_LINES = ['Unit 4', 'Suite 2', 'First Floor', 'Riverside Business Park', 'Enterprise House']
// Norfolk towns with their postcode districts
const TOWNS = [
  { town: 'Norwich', districts: ['NR1', 'NR2', 'NR3', 'NR4', 'NR5', 'NR6', 'NR7'] },
  { town: 'Great Yarmouth', districts: ['NR30', 'NR31'] },
  { town: "King's Lynn", districts: ['PE30', 'PE34'] },
  { town: 'Thetford', districts: ['IP24'] },
  { town: 'Dereham', districts: ['NR19', 'NR20'] },
  { town: 'Wymondham', districts: ['NR18'] },
  { town: 'Cromer', districts: ['NR27'] },
  { town: 'North Walsham', districts: ['NR28'] },
  { town: 'Fakenham', districts: ['NR21'] },
  { town: 'Swaffham', districts: ['PE37'] }
]
const LEVY_DESCRIPTION = 'Nature Restoration Levy'
const POSTCODE_LETTERS = 'ABDEFGHJLNPQRSTUWXYZ'
const DEFAULTS = Object.freeze({
  profileClass: 'NRL Standard',
  countryCode: 'GB',
  taxCode: 'UK OUT OF SCOPE',
  uom: 'Ea',
  memoLineName: 'NRL001',
  salespersonNumber: '99999999',
  currency: 'GBP',
  lineType: 'LINE'
})
const FILE_PREFIX = Object.freeze({ customer: 'NRLCUST', invoice: 'NRLINV' })
const BATCH_ID_DIGITS = Object.freeze({ customer: 8, invoice: 9 })
const TRX_NUMBERS_PER_SEQUENCE = 10000

/**
 * @typedef {object} GeneratorOptions
 * @property {number} customers
 * @property {number} invoices
 * @property {number} credits
 * @property {number} maxLines
 * @property {number} debitMemos
 * @property {number} sequence
 * @property {number} firstCustomer
 * @property {number} seed
 * @property {Date} date
 * @property {string} dateFormat
 * @property {string} eol
 * @property {boolean} bom
 * @property {string} out
 */

/**
 * @typedef {object} Pickers
 * @property {(min: number, max: number) => number} int
 * @property {(items: any[]) => any} pick
 * @property {(probability: number) => boolean} chance
 */

/**
 * @typedef {object} Transaction
 * @property {string} batchId
 * @property {string} trxNumber
 * @property {string} trxDate
 * @property {string} category
 * @property {string} customerNumber
 * @property {string} nrlReference
 */

/**
 * @typedef {object} SsclFile
 * @property {string} batchId
 * @property {Record<string, string | number>[]} lines
 * @property {string[]} fileLines
 */

const fail = (message) => {
  console.error(`Error: ${message}\n\n${HELP}`)
  process.exit(1)
}

const toInteger = ({ name, value, min }) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= min ? number : fail(`--${name} must be an integer >= ${min}`)
}

const readOptions = () => {
  const { values } = parseArgs({
    options: {
      customers: { type: 'string', default: '10' },
      invoices: { type: 'string' },
      'max-lines': { type: 'string', default: '3' },
      credits: { type: 'string', default: '0' },
      'debit-memos': { type: 'string', default: '0' },
      sequence: { type: 'string', default: '1' },
      'first-customer': { type: 'string', default: '123456' },
      date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
      time: { type: 'string', default: new Date().toISOString().slice(11, 19) },
      'date-format': { type: 'string', default: 'example' },
      seed: { type: 'string', default: '1' },
      eol: { type: 'string', default: 'lf' },
      bom: { type: 'boolean', default: false },
      out: { type: 'string', default: 'sample-data' },
      help: { type: 'boolean', default: false }
    }
  })
  if (values.help) {
    console.log(HELP)
    process.exit(0)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date)) fail('--date must be yyyy-mm-dd')
  if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(values.time)) fail('--time must be hh:mm:ss')
  const date = new Date(`${values.date}T${values.time}Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== values.date) fail('--date must be a real date')
  if (!['example', 'spec'].includes(values['date-format'])) fail('--date-format must be example or spec')
  if (!['lf', 'crlf'].includes(values.eol)) fail('--eol must be lf or crlf')
  const customers = toInteger({ name: 'customers', value: values.customers, min: 1 })
  const invoices = toInteger({ name: 'invoices', value: values.invoices ?? customers, min: 1 })
  const credits = toInteger({ name: 'credits', value: values.credits, min: 0 })
  if (credits > invoices) fail('--credits cannot exceed --invoices')
  return {
    customers,
    invoices,
    credits,
    maxLines: toInteger({ name: 'max-lines', value: values['max-lines'], min: 1 }),
    debitMemos: toInteger({ name: 'debit-memos', value: values['debit-memos'], min: 0 }),
    sequence: toInteger({ name: 'sequence', value: values.sequence, min: 1 }),
    firstCustomer: toInteger({ name: 'first-customer', value: values['first-customer'], min: 1 }),
    seed: toInteger({ name: 'seed', value: values.seed, min: 0 }),
    date,
    dateFormat: values['date-format'],
    eol: values.eol === 'crlf' ? '\r\n' : '\n',
    bom: values.bom,
    out: resolve(values.out)
  }
}

// mulberry32: small seeded PRNG so runs are reproducible
const createRandom = (seed) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const createPickers = (random) => {
  const int = (min, max) => min + Math.floor(random() * (max - min + 1))
  const pick = (items) => items[int(0, items.length - 1)]
  return { int, pick, chance: (probability) => random() < probability }
}

const pad = (value, length) => String(value).padStart(length, '0')

/**
 * @param {object} params
 * @param {Date} params.date
 * @param {boolean} params.upperCase
 * @returns {string}
 */
const formatOracleDate = ({ date, upperCase }) => {
  const day = pad(date.getUTCDate(), 2)
  const month = MONTHS[date.getUTCMonth()]
  const year = String(date.getUTCFullYear())
  return `${day}-${upperCase ? month.toUpperCase() : month}-${year}`
}

/**
 * @param {object} params
 * @param {'customer' | 'invoice'} params.kind
 * @param {Date} params.date
 * @returns {string} e.g. rainv_NRLCUST_20261127153804.dat
 */
const toFileName = ({ kind, date }) =>
  `rainv_${FILE_PREFIX[kind]}_${date.toISOString().slice(0, 19).replaceAll(/\D/g, '')}.dat`

const toBatchId = ({ kind, sequence }) => `${FILE_PREFIX[kind]}${pad(sequence, BATCH_ID_DIGITS[kind])}`

/**
 * @param {object} params
 * @param {string} params.batchId
 * @param {string} params.customerNumber
 * @param {number} params.index
 * @param {Pickers} params.pickers
 * @returns {Record<string, string | number>}
 */
const buildCustomerLine = ({ batchId, customerNumber, index, pickers: { int, pick, chance } }) => {
  const firstName = pick(FIRST_NAMES)
  const lastName = pick(LAST_NAMES)
  const contactName = `${firstName} ${lastName}`
  const { town, districts } = pick(TOWNS)
  return {
    recordType: RECORD_TYPE.LINE,
    batchId,
    customerNumber,
    customerName: chance(0.7) ? `${pick(ORG_STEMS)} ${pick(ORG_SUFFIXES)}` : contactName,
    customerAddressRef: customerNumber,
    primarySiteFlag: 'Y',
    address1: `${int(1, 199)} ${pick(STREETS)}`,
    address2: chance(0.4) ? pick(SECOND_LINES) : '',
    townOrCity: town,
    postCode: `${pick(districts)} ${int(1, 9)}${pick(POSTCODE_LETTERS)}${pick(POSTCODE_LETTERS)}`,
    // 01632 960xxx is reserved by Ofcom for fictional use
    telNo: `01632960${pad(int(0, 999), 3)}`,
    contactName,
    profileClass: DEFAULTS.profileClass,
    countryCode: DEFAULTS.countryCode,
    emailAddress: `${firstName}.${lastName}${index + 1}@example.com`.toLowerCase()
  }
}

/**
 * @param {object} params
 * @param {Transaction} params.transaction
 * @param {number} params.lineNumber
 * @param {number} params.unitPricePence
 * @param {string} params.description
 * @param {{ trxNumber?: string, lineNumber?: string }} [params.reference]
 * @returns {Record<string, string | number>}
 */
const buildInvoiceLine = ({ transaction, lineNumber, unitPricePence, description, reference = {} }) => ({
  recordType: RECORD_TYPE.LINE,
  batchId: transaction.batchId,
  trxNumber: transaction.trxNumber,
  trxDate: transaction.trxDate,
  trxCurrency: DEFAULTS.currency,
  trxType: transaction.category,
  trxComments: `Nature Restoration Levy for application ${transaction.nrlReference}`,
  taxCode: DEFAULTS.taxCode,
  lineNumber,
  lineQuantity: 1,
  lineUom: DEFAULTS.uom,
  lineUnitPrice: unitPricePence / 100,
  lineDescription: description,
  memoLineName: DEFAULTS.memoLineName,
  refTrxNumber: reference.trxNumber ?? '',
  refLineNumber: reference.lineNumber ?? '',
  custAccountRef: transaction.customerNumber,
  printingOption: PRINTING_OPTION.PRINT,
  lineType: DEFAULTS.lineType,
  amount: unitPricePence / 100,
  salespersonNumber: DEFAULTS.salespersonNumber,
  headerAttributeCategory: transaction.category,
  headerAttribute11: transaction.nrlReference
})

/**
 * @param {object} params
 * @param {GeneratorOptions} params.options
 * @param {string} params.batchId
 * @param {string} params.trxDate
 * @param {string[]} params.customerNumbers
 * @param {Pickers} params.pickers
 * @returns {Record<string, string | number>[]}
 */
const buildInvoiceLines = ({ options, batchId, trxDate, customerNumbers, pickers }) => {
  const { int, pick } = pickers
  const firstTrxNumber = (options.sequence - 1) * TRX_NUMBERS_PER_SEQUENCE + 1
  const total = options.invoices + options.credits + options.debitMemos
  if (total > TRX_NUMBERS_PER_SEQUENCE) fail(`at most ${TRX_NUMBERS_PER_SEQUENCE} transactions per file`)
  const toTransaction = ({ offset, category, customerNumber, nrlReference }) => ({
    batchId,
    trxDate,
    category,
    customerNumber,
    nrlReference,
    trxNumber: `${FILE_PREFIX.invoice}${firstTrxNumber + offset}`
  })
  const randomLevyLine = ({ transaction, lineNumber }) =>
    buildInvoiceLine({ transaction, lineNumber, unitPricePence: int(5000, 2500000), description: LEVY_DESCRIPTION })

  const invoices = Array.from({ length: options.invoices }, (_, i) => {
    const transaction = toTransaction({
      offset: i,
      category: TRANSACTION_CATEGORY.INVOICE,
      customerNumber: customerNumbers[i % customerNumbers.length],
      nrlReference: `${CUSTOMER_REF_PREFIX}${pad(int(1, 999999), 6)}`
    })
    const lineCount = int(1, options.maxLines)
    return Array.from({ length: lineCount }, (_, j) => randomLevyLine({ transaction, lineNumber: j + 1 }))
  })

  const credits = invoices.slice(0, options.credits).map((invoiceLines, i) => {
    const [{ custAccountRef, headerAttribute11, trxNumber }] = invoiceLines
    const transaction = toTransaction({
      offset: options.invoices + i,
      category: TRANSACTION_CATEGORY.CREDIT_NOTE,
      customerNumber: custAccountRef,
      nrlReference: headerAttribute11
    })
    return invoiceLines.map((line) =>
      buildInvoiceLine({
        transaction,
        lineNumber: line.lineNumber,
        unitPricePence: -Math.round(line.amount * 100),
        description: line.lineDescription,
        reference: { trxNumber, lineNumber: String(line.lineNumber) }
      })
    )
  })

  const debitMemos = Array.from({ length: options.debitMemos }, (_, i) => {
    const [{ custAccountRef, headerAttribute11 }] = invoices[i % invoices.length]
    const transaction = toTransaction({
      offset: options.invoices + options.credits + i,
      category: TRANSACTION_CATEGORY.DEBIT_MEMO,
      customerNumber: custAccountRef,
      nrlReference: headerAttribute11
    })
    return [randomLevyLine({ transaction, lineNumber: 1 })]
  })

  return [...invoices, ...credits, ...debitMemos].flat()
}

/**
 * @param {object} params
 * @param {import('./sscl-common.js').FieldSpec[]} params.fields
 * @param {string} params.text
 * @returns {Record<string, string>}
 */
const parseRecord = ({ fields, text }) =>
  Object.fromEntries(text.split(FIELD_DELIMITER).slice(0, fields.length).map((value, i) => [fields[i].key, value]))

/**
 * Validates the serialised text, not the in-memory objects, so the check covers what SSCL will receive.
 * @param {object} params
 * @param {string} params.name
 * @param {string[]} params.fileLines
 * @param {import('joi').ObjectSchema} params.schema
 * @param {import('./sscl-common.js').FieldSpec[]} params.headerFields
 * @param {import('./sscl-common.js').FieldSpec[]} params.lineFields
 * @param {import('./sscl-common.js').FieldSpec[]} params.trailerFields
 * @returns {void}
 */
const assertValidFile = ({ name, fileLines, schema, headerFields, lineFields, trailerFields }) => {
  const { error } = schema.validate({
    header: parseRecord({ fields: headerFields, text: fileLines[0] }),
    lines: fileLines.slice(1, -1).map((text) => parseRecord({ fields: lineFields, text })),
    trailer: parseRecord({ fields: trailerFields, text: fileLines.at(-1) })
  })
  if (error) {
    console.error(`${name} file failed validation: ${error.message}`)
    process.exit(1)
  }
}

/**
 * @param {object} params
 * @param {GeneratorOptions} params.options
 * @param {string} params.fileName
 * @param {string[]} params.fileLines
 * @returns {string}
 */
const writeDataFile = ({ options, fileName, fileLines }) => {
  const path = join(options.out, fileName)
  writeFileSync(path, `${options.bom ? '﻿' : ''}${fileLines.join(options.eol)}${options.eol}`)
  return path
}

/**
 * @param {object} params
 * @param {GeneratorOptions} params.options
 * @param {Pickers} params.pickers
 * @param {string} params.oracleDate
 * @returns {SsclFile}
 */
const buildCustomerFile = ({ options, pickers, oracleDate }) => {
  const batchId = toBatchId({ kind: 'customer', sequence: options.sequence })
  const lines = Array.from({ length: options.customers }, (_, index) =>
    buildCustomerLine({
      batchId,
      customerNumber: `${CUSTOMER_REF_PREFIX}${options.firstCustomer + index}`,
      index,
      pickers
    })
  )
  const header = { recordType: RECORD_TYPE.HEADER, batchId, source: SSCL_SOURCE, batchDate: oracleDate }
  return { batchId, lines, fileLines: toCustomerFileLines({ header, lines }) }
}

/**
 * @param {object} params
 * @param {GeneratorOptions} params.options
 * @param {Pickers} params.pickers
 * @param {string} params.oracleDate
 * @param {string[]} params.customerNumbers
 * @returns {SsclFile}
 */
const buildInvoiceFile = ({ options, pickers, oracleDate, customerNumbers }) => {
  const batchId = toBatchId({ kind: 'invoice', sequence: options.sequence })
  const lines = buildInvoiceLines({ options, batchId, trxDate: oracleDate, customerNumbers, pickers })
  const header = { recordType: RECORD_TYPE.HEADER, batchId, batchDate: oracleDate, source: SSCL_SOURCE }
  return { batchId, lines, fileLines: toInvoiceFileLines({ header, lines }) }
}

/**
 * @param {object} params
 * @param {SsclFile} params.customerFile
 * @param {SsclFile} params.invoiceFile
 * @returns {void}
 */
const assertValidFiles = ({ customerFile, invoiceFile }) => {
  assertValidFile({
    name: 'customer',
    fileLines: customerFile.fileLines,
    schema: customerFileSchema,
    headerFields: customerHeaderFields,
    lineFields: customerLineFields,
    trailerFields: customerTrailerFields
  })
  assertValidFile({
    name: 'invoice',
    fileLines: invoiceFile.fileLines,
    schema: invoiceFileSchema,
    headerFields: invoiceHeaderFields,
    lineFields: invoiceLineFields,
    trailerFields: invoiceTrailerFields
  })
}

const main = () => {
  const options = readOptions()
  const pickers = createPickers(createRandom(options.seed))
  // The SSCL example files use DD-MON-YYYY in the customer file and DD-Mon-YYYY in the invoice file
  const customerFile = buildCustomerFile({ options, pickers, oracleDate: formatOracleDate({ date: options.date, upperCase: true }) })
  const customerNumbers = customerFile.lines.map(({ customerNumber }) => customerNumber)
  const invoiceFile = buildInvoiceFile({
    options,
    pickers,
    oracleDate: formatOracleDate({ date: options.date, upperCase: options.dateFormat === 'spec' }),
    customerNumbers
  })
  assertValidFiles({ customerFile, invoiceFile })

  mkdirSync(options.out, { recursive: true })
  const customerPath = writeDataFile({ options, fileName: toFileName({ kind: 'customer', date: options.date }), fileLines: customerFile.fileLines })
  const invoicePath = writeDataFile({ options, fileName: toFileName({ kind: 'invoice', date: options.date }), fileLines: invoiceFile.fileLines })

  const transactionCount = new Set(invoiceFile.lines.map(({ trxNumber }) => trxNumber)).size
  console.log(`customer: ${customerPath}`)
  console.log(`  batch ${customerFile.batchId}, ${customerFile.lines.length} customers, validated OK`)
  console.log(`invoice:  ${invoicePath}`)
  console.log(`  batch ${invoiceFile.batchId}, ${transactionCount} transactions, ${invoiceFile.lines.length} lines, total ${invoiceFile.fileLines.at(-1).split(FIELD_DELIMITER)[3]}, validated OK`)
}

main()
