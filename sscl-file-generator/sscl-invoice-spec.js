import joi from 'joi'
import {
  RECORD_TYPE,
  SSCL_SOURCE,
  blankField,
  customerRef,
  money,
  oracleDate,
  optionalText,
  sharesHeaderBatchId,
  text,
  toDelimitedLine,
  toObjectSchema
} from './sscl-common.js'

export const VAT_CODES = Object.freeze([
  'DOMESTIC RATE', 'EU EXEMPT', 'EU OUT OF SCOPE', 'EU REDUCED', 'EU REDUCED OFFSET', 'EU STD',
  'EU STD OFFSET', 'EU TEMP REDUCED', 'EU TEMP REDUCED OFFSET', 'EU ZERO', 'EXEMPT', 'OUT OF SCOPE',
  'RW EXEMPT', 'RW OUT OF SCOPE', 'RW REDUCED', 'RW REDUCED OFFSET', 'RW STD', 'RW STD OFFSET',
  'RW TEMP REDUCED', 'RW TEMP REDUCED OFFSET', 'RW ZERO', 'STD', 'UK EXEMPT', 'UK OUT OF SCOPE',
  'UK REDUCED', 'UK STD', 'UK TEMP REDUCED', 'UK ZERO', 'ZERO'
])

export const TRANSACTION_CATEGORY = Object.freeze({
  INVOICE: 'NRL Invoice',
  DEBIT_MEMO: 'NRL Debit Memo',
  CREDIT_NOTE: 'NRL Credit Note'
})

export const PRINTING_OPTION = Object.freeze({ PRINT: 'PRI', DO_NOT_PRINT: 'NOT' })

// The example file has 14 more empty columns than the spec lists before HEADER_ATTRIBUTE_CATEGORY,
// which it places at position 84
const UNDOCUMENTED_COLUMN_COUNT = 14

const HEADER_LEVEL_KEYS = [
  'trxDate', 'trxCurrency', 'trxType', 'custAccountRef', 'custAddressRef',
  'headerAttributeCategory', 'headerAttribute11'
]

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const invoiceHeaderFields = [
  { key: 'recordType', column: 'RECORD TYPE', schema: joi.string().valid(RECORD_TYPE.HEADER).required() },
  { key: 'batchId', column: 'BATCH ID', schema: text(20).required() },
  { key: 'batchDate', column: 'BATCH DATE', schema: oracleDate.required() },
  { key: 'source', column: 'SOURCE', schema: joi.string().valid(SSCL_SOURCE).required() }
]

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const invoiceLineFields = [
  { key: 'recordType', column: 'RECORD TYPE', schema: joi.string().valid(RECORD_TYPE.LINE).required() },
  { key: 'batchId', column: 'BATCH ID', schema: text(20).required() },
  { key: 'trxNumber', column: 'TRX NO.', schema: text(50).required() },
  { key: 'trxDate', column: 'TRX DATE', schema: oracleDate.required() },
  { key: 'trxCurrency', column: 'TRX CURRENCY', schema: joi.string().valid('GBP').required() },
  { key: 'trxType', column: 'TRX TYPE', schema: text(20).required() },
  { key: 'trxComments', column: 'TRX COMMENTS', schema: optionalText(240) },
  { key: 'taxCode', column: 'TAX CODE', schema: joi.string().valid(...VAT_CODES, '') },
  { key: 'lineNumber', column: 'LINE NO.', schema: joi.number().integer().min(1).required() },
  blankField('custAccountName', 'CUST ACCOUNT NAME'),
  { key: 'lineQuantity', column: 'LINE QTY', schema: money.required() },
  { key: 'lineUom', column: 'LINE UOM', schema: optionalText(25) },
  { key: 'lineUnitPrice', column: 'LINE UNIT PRICE', schema: money.required() },
  { key: 'lineDescription', column: 'LINE DESCRIPTION', schema: optionalText(240) },
  { key: 'memoLineName', column: 'MEMO LINE NAME', schema: text(50).required() },
  { key: 'refTrxNumber', column: 'REF TRX NO.', schema: optionalText(150) },
  { key: 'refLineNumber', column: 'REF LINE NO.', schema: optionalText(150) },
  blankField('refTrxLineId', 'REF TRX LINE ID'),
  blankField('trxLineDff1', 'TRX LINE DFF1'),
  blankField('trxLineReference', 'TRX LINE REFERENCE'),
  { key: 'custAccountRef', column: 'CUST ACCOUNT REF', schema: customerRef.required() },
  { key: 'custAddressRef', column: 'CUST ADDRESS REF', schema: optionalText(240) },
  { key: 'termsName', column: 'TERMS NAME', schema: optionalText(15) },
  { key: 'printingOption', column: 'PRINTING OPTION', schema: joi.string().valid(...Object.values(PRINTING_OPTION), '') },
  { key: 'trxHeaderComments', column: 'TRX HEADER COMMENTS', schema: optionalText(240) },
  { key: 'trxHeaderReference', column: 'TRX HEADER REFERENCE', schema: optionalText(150) },
  { key: 'trxRefAttribute3', column: 'TRX REF ATTRIBUTE3', schema: optionalText(150) },
  { key: 'trxRefContext', column: 'TRX REF CONTEXT', schema: optionalText(30) },
  { key: 'trxHeaderAttribute1', column: 'TRX HEADER ATTRIBUTE1', schema: optionalText(150) },
  { key: 'lineType', column: 'LINE TYPE', schema: joi.string().valid('LINE').required() },
  { key: 'amount', column: 'AMOUNT', schema: money.required() },
  blankField('linkToLineAttribute1', 'LINK TO LINE ATTRIBUTE1'),
  blankField('linkToLineAttribute2', 'LINK TO LINE ATTRIBUTE2'),
  blankField('linkToLineAttribute3', 'LINK TO LINE ATTRIBUTE3'),
  { key: 'poNumber', column: 'PO NUMBER', schema: optionalText(50) },
  { key: 'specialMessage', column: 'SPECIAL MESSAGE', schema: optionalText(150) },
  { key: 'salespersonNumber', column: 'SALESPERSON NUMBER', schema: optionalText(60) },
  { key: 'salespersonName', column: 'SALESPERSON NAME', schema: optionalText(100) },
  ...Array.from({ length: 13 }, (_, i) => blankField(`trxLineDff${i + 2}`, `TRX LINE DFF${i + 2}`)),
  blankField('salespersonId', 'SALESPERSON ID'),
  blankField('specialInstruction', 'SPECIAL INSTRUCTION'),
  blankField('errorMessage', 'ERROR MESSAGE'),
  blankField('recordStatus', 'RECORD STATUS'),
  blankField('dataFileName', 'DATA FILE NAME'),
  blankField('requestId', 'REQUEST ID'),
  blankField('trxTypeId', 'TRX TYPE ID'),
  blankField('customerRef', 'CUSTOMER REF'),
  blankField('customerId', 'CUSTOMER ID'),
  blankField('billAddressRef', 'BILL ADDRESS REF'),
  blankField('convRate', 'CONV RATE'),
  blankField('termId', 'TERM ID'),
  blankField('attribute15', 'ATTRIBUTE15'),
  blankField('linkToLineContext', 'LINK TO LINE CONTEXT'),
  blankField('qtySign', 'QTY SIGN'),
  blankField('shipAddressRef', 'SHIP ADDRESS REF'),
  blankField('trxHeaderAttribute2', 'TRX HEADER ATTRIBUTE2'),
  blankField('trxHeaderAttribute3', 'TRX HEADER ATTRIBUTE3'),
  ...Array.from({ length: UNDOCUMENTED_COLUMN_COUNT }, (_, i) => blankField(`undocumented${i + 1}`, '(not in spec)')),
  { key: 'headerAttributeCategory', column: 'HEADER_ATTRIBUTE_CATEGORY', schema: joi.string().valid(...Object.values(TRANSACTION_CATEGORY)).required() },
  { key: 'headerAttribute11', column: 'HEADER_ATTRIBUTE11', schema: text(150).required() }
]

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const invoiceTrailerFields = [
  { key: 'recordType', column: 'RECORD TYPE', schema: joi.string().valid(RECORD_TYPE.TRAILER).required() },
  { key: 'batchId', column: 'BATCH ID', schema: text(20).required() },
  { key: 'trxLineCount', column: 'TRX LINE COUNT', schema: joi.number().integer().min(1).required() },
  { key: 'trxAmount', column: 'TRX AMOUNT', schema: money.required() },
  { key: 'trxDistCount', column: 'TRX DIST COUNT', schema: joi.number().valid(0).required() }
]

const toPence = (value) => Math.round(Number(value) * 100)

export const invoiceHeaderSchema = toObjectSchema(invoiceHeaderFields)

export const invoiceLineSchema = toObjectSchema(invoiceLineFields).custom(
  function checkInvoiceLine(line, helpers) {
    if (toPence(line.amount) !== Math.round(line.lineQuantity * line.lineUnitPrice * 100)) {
      return helpers.message({ custom: 'amount must equal lineQuantity × lineUnitPrice' })
    }
    if (!line.salespersonNumber && !line.salespersonName) {
      return helpers.message({ custom: 'salespersonNumber or salespersonName is required' })
    }
    return line
  }
)

export const invoiceTrailerSchema = toObjectSchema(invoiceTrailerFields)

/**
 * @param {Record<string, string | number>[]} lines
 * @returns {string | undefined} error message, if any
 */
const findTransactionError = (lines) => {
  const byTrx = Map.groupBy(lines, (line) => line.trxNumber)
  for (const [trxNumber, trxLines] of byTrx) {
    const lineNumbers = trxLines.map((line) => Number(line.lineNumber)).sort((a, b) => a - b)
    if (lineNumbers.some((lineNumber, i) => lineNumber !== i + 1)) {
      return `transaction ${trxNumber} line numbers must run 1..n`
    }
    const [first] = trxLines
    if (!trxLines.every((line) => HEADER_LEVEL_KEYS.every((key) => line[key] === first[key]))) {
      return `transaction ${trxNumber} lines must share the same header-level values`
    }
  }
  return undefined
}

export const invoiceFileSchema = joi
  .object({
    header: invoiceHeaderSchema.required(),
    lines: joi.array().items(invoiceLineSchema).min(1).required(),
    trailer: invoiceTrailerSchema.required()
  })
  .custom(function checkInvoiceFileConsistency(file, helpers) {
    const { header, lines, trailer } = file
    if (!sharesHeaderBatchId({ header, records: [...lines, trailer] })) {
      return helpers.message({ custom: 'every record must carry the header batchId' })
    }
    if (trailer.trxLineCount !== lines.length) {
      return helpers.message({ custom: 'trailer trxLineCount must equal the number of line records' })
    }
    if (toPence(trailer.trxAmount) !== lines.reduce((sum, line) => sum + toPence(line.amount), 0)) {
      return helpers.message({ custom: 'trailer trxAmount must equal the sum of line amounts' })
    }
    const transactionError = findTransactionError(lines)
    return transactionError ? helpers.message({ custom: transactionError }) : file
  })

/**
 * @param {object} params
 * @param {Record<string, string>} params.header
 * @param {Record<string, string | number>[]} params.lines
 * @returns {string[]}
 */
export const toInvoiceFileLines = ({ header, lines }) => [
  toDelimitedLine({ fields: invoiceHeaderFields, record: header, trailingDelimiter: true }),
  ...lines.map((line) => toDelimitedLine({ fields: invoiceLineFields, record: line })),
  toDelimitedLine({
    fields: invoiceTrailerFields,
    record: {
      recordType: RECORD_TYPE.TRAILER,
      batchId: header.batchId,
      trxLineCount: lines.length,
      trxAmount: lines.reduce((sum, line) => sum + toPence(line.amount), 0) / 100,
      trxDistCount: 0
    },
    trailingDelimiter: true
  })
]
