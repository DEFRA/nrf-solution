import joi from 'joi'
import {
  RECORD_TYPE,
  SSCL_SOURCE,
  blankField,
  customerRef,
  oracleDate,
  optionalText,
  sharesHeaderBatchId,
  text,
  toDelimitedLine,
  toObjectSchema
} from './sscl-common.js'

const directDebitOnly = joi.string().valid('')

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const customerHeaderFields = [
  { key: 'recordType', column: 'RECORD_TYPE', schema: joi.string().valid(RECORD_TYPE.HEADER).required() },
  { key: 'batchId', column: 'BATCH_ID', schema: text(20).required() },
  { key: 'source', column: 'SOURCE', schema: joi.string().valid(SSCL_SOURCE).required() },
  { key: 'batchDate', column: 'BATCH_DATE', schema: oracleDate.required() }
]

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const customerLineFields = [
  { key: 'recordType', column: 'RECORD_TYPE', schema: joi.string().valid(RECORD_TYPE.LINE).required() },
  { key: 'batchId', column: 'BATCH_ID', schema: text(20).required() },
  { key: 'customerNumber', column: 'CUSTOMER_NUMBER', schema: customerRef.required() },
  blankField('deptCode', 'DEPT_CODE'),
  blankField('customerNumberAlt', 'CUSTOMER_NUMBER_ALT'),
  { key: 'customerName', column: 'CUSTOMER_NAME', schema: text(240).required() },
  { key: 'customerAddressRef', column: 'CUSTOMER_ADDRESS_REF', schema: optionalText(40) },
  { key: 'primarySiteFlag', column: 'PRIMARY_SITE_FLAG', schema: joi.string().valid('Y', '') },
  { key: 'address1', column: 'ADDRESS1', schema: text(240).required() },
  { key: 'address2', column: 'ADDRESS2', schema: optionalText(240) },
  { key: 'address3', column: 'ADDRESS3', schema: optionalText(240) },
  { key: 'address4', column: 'ADDRESS4', schema: optionalText(240) },
  { key: 'townOrCity', column: 'ADDRESS5', schema: text(60).required() },
  { key: 'postCode', column: 'POST_CODE', schema: text(20).required() },
  { key: 'telNo', column: 'TEL_NO', schema: optionalText(20) },
  { key: 'contactName', column: 'CONTACT_NAME', schema: optionalText(60) },
  { key: 'profileClass', column: 'PROFILE_CLASS', schema: optionalText(30) },
  { key: 'vatCode', column: 'VAT_CODE', schema: optionalText(12) },
  { key: 'field1', column: 'FIELD1', schema: optionalText(30) },
  { key: 'counterPartyId', column: 'FIELD2', schema: optionalText(30) },
  ...Array.from({ length: 7 }, (_, i) => ({ key: `field${i + 3}`, column: `FIELD${i + 3}`, schema: optionalText(30) })),
  blankField('field10', 'FIELD10'),
  blankField('dunsNumber', 'DUNS_NUMBER'),
  { key: 'bankSortCode', column: 'BANK_SORT_CODE', schema: directDebitOnly },
  { key: 'bankAccountNumber', column: 'BANK_ACCOUNT_NUMBER', schema: directDebitOnly },
  { key: 'accountName', column: 'ACCOUNT_NAME', schema: directDebitOnly },
  { key: 'countryCode', column: 'ADDRESS6', schema: joi.string().pattern(/^[A-Z]{2}$/).required() },
  { key: 'emailAddress', column: 'EMAIL_ADDRESS', schema: text(240).email({ tlds: false }).allow('') }
]

/** @type {import('./sscl-common.js').FieldSpec[]} */
export const customerTrailerFields = [
  { key: 'recordType', column: 'RECORD_TYPE', schema: joi.string().valid(RECORD_TYPE.TRAILER).required() },
  { key: 'batchId', column: 'BATCH_ID', schema: text(20).required() },
  { key: 'recordCount', column: 'RECORD_COUNT', schema: joi.number().integer().min(3).required() }
]

export const customerHeaderSchema = toObjectSchema(customerHeaderFields)

export const customerLineSchema = toObjectSchema(customerLineFields).custom(
  function requireContactForTelOrEmail(line, helpers) {
    const hasContactMethod = Boolean(line.telNo || line.emailAddress)
    return hasContactMethod && !line.contactName
      ? helpers.message({ custom: 'contactName is required when telNo or emailAddress is provided' })
      : line
  }
)

export const customerTrailerSchema = toObjectSchema(customerTrailerFields)

export const customerFileSchema = joi
  .object({
    header: customerHeaderSchema.required(),
    lines: joi.array().items(customerLineSchema).min(1).required(),
    trailer: customerTrailerSchema.required()
  })
  .custom(function checkCustomerFileConsistency(file, helpers) {
    if (!sharesHeaderBatchId({ header: file.header, records: [...file.lines, file.trailer] })) {
      return helpers.message({ custom: 'every record must carry the header batchId' })
    }
    if (file.trailer.recordCount !== file.lines.length + 2) {
      return helpers.message({ custom: 'trailer recordCount must equal lines + header + trailer' })
    }
    return file
  })

/**
 * @param {object} params
 * @param {Record<string, string>} params.header
 * @param {Record<string, string>[]} params.lines
 * @returns {string[]}
 */
export const toCustomerFileLines = ({ header, lines }) => [
  toDelimitedLine({ fields: customerHeaderFields, record: header }),
  ...lines.map((line) => toDelimitedLine({ fields: customerLineFields, record: line })),
  toDelimitedLine({
    fields: customerTrailerFields,
    record: { recordType: RECORD_TYPE.TRAILER, batchId: header.batchId, recordCount: lines.length + 2 }
  })
]
